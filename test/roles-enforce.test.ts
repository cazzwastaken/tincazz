import { container } from '@sapphire/framework';
import { PermissionFlagsBits } from 'discord.js';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import { openDatabase } from '../src/db/index.js';
import {
  beginQuarantine,
  endQuarantine,
  setQuarantineRoleStatus,
} from '../src/features/antinuke/store.js';
import {
  addAlwaysRole,
  createRestoreGuard,
  enforceAlwaysRoles,
  isEligible,
  removeAlwaysRole,
} from '../src/features/roles/index.js';
import { setLogChannel } from '../src/features/settings/store.js';
import { testEnv } from './support/env.js';

describe('restore guard', () => {
  it('allows five, trips once, then blocks until the oldest expires', () => {
    const guard = createRestoreGuard();
    for (let i = 0; i < 5; i++) expect(guard.take('a', i)).toBe('ok');
    expect(guard.blocked('a', 5)).toBe(false);
    expect(guard.take('a', 5)).toBe('tripped');
    expect(guard.blocked('a', 6)).toBe(true);
    expect(guard.take('a', 6)).toBe('blocked');
    expect(guard.take('a', 599_999)).toBe('blocked');
    expect(guard.blocked('a', 600_000)).toBe(false);
    expect(guard.take('a', 600_000)).toBe('ok');
    expect(guard.take('a', 600_000)).toBe('tripped');
  });

  it('gives back a refunded take', () => {
    const guard = createRestoreGuard(1, 100);
    expect(guard.take('a', 0)).toBe('ok');
    guard.refund('a', 0);
    expect(guard.take('a', 1)).toBe('ok');
  });

  it('keeps keys independent', () => {
    const guard = createRestoreGuard(1, 100);
    expect(guard.take('a', 0)).toBe('ok');
    expect(guard.take('a', 0)).toBe('tripped');
    expect(guard.take('b', 0)).toBe('ok');
  });
});

let client: ReturnType<typeof createClient>;
let send: ReturnType<typeof vi.fn>;
let guildSeq = 100;
let guildId: string;

beforeAll(() => {
  client = createClient(testEnv);
});

beforeEach(() => {
  // The guard, the reported failures and the locks are module state: one guild per test.
  guildId = String(guildSeq++);
  container.db = openDatabase(':memory:');
  container.logger = { warn: vi.fn(), info: vi.fn(), error: vi.fn() } as never;
  send = vi.fn(async () => ({}));
  client.channels.cache.set('50', { id: '50', isSendable: () => true, send } as never);
  setLogChannel(container.db, guildId, 'mod', '50', 1);
  setLogChannel(container.db, guildId, 'config', '50', 1);
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 30));
const cards = () => send.mock.calls.map((call) => JSON.stringify(call[0]));
const always = (...ids: string[]) => {
  ids.forEach((id, i) => {
    addAlwaysRole(container.db, guildId, id, i);
  });
};

function stub(options: { bot?: boolean; pending?: boolean | null; held?: string[] } = {}) {
  const role = (id: string, position = 2, permissions = 0n) =>
    [
      id,
      {
        id,
        guild: { id: guildId },
        position,
        managed: false,
        permissions: { bitfield: permissions },
      },
    ] as const;
  const guildRoles = new Map([
    role('10'),
    role('12'),
    role('11', 20),
    role('13', 2, PermissionFlagsBits.BanMembers),
  ]);
  const held = new Map((options.held ?? []).map((id) => [id, {}]));
  const add = vi.fn(async (id: string, _reason: string) => {
    held.set(id, {});
  });
  const member = {
    pending: options.pending === undefined ? false : options.pending,
    user: { id: '7', bot: options.bot ?? false },
    guild: {
      id: guildId,
      roles: { cache: guildRoles },
      members: { me: { roles: { highest: { position: 10 } }, permissions: { has: () => true } } },
    },
    roles: { cache: held, add },
  } as never;
  return { member, add, held, guildRoles };
}

describe('enforceAlwaysRoles', () => {
  it('leaves bots and unscreened members alone', async () => {
    always('10');
    for (const options of [{ bot: true }, { pending: true }, { pending: null }]) {
      const { member, add } = stub(options);
      expect(isEligible(member)).toBe(false);
      expect(await enforceAlwaysRoles(member)).toEqual({ added: [], failures: [] });
      expect(add).not.toHaveBeenCalled();
    }
  });

  it('adds every missing role one at a time, never as an array, silently', async () => {
    always('10', '12');
    const { member, add } = stub();
    expect(await enforceAlwaysRoles(member)).toEqual({ added: ['10', '12'], failures: [] });
    expect(add.mock.calls).toEqual([
      ['10', 'always-role'],
      ['12', 'always-role'],
    ]);
    await settle();
    expect(send).not.toHaveBeenCalled();
  });

  it('never gives back a role anti-nuke took, even on a member update that removed it', async () => {
    always('10', '12');
    beginQuarantine(container.db, { guildId, userId: '7', roleIds: ['10'], now: 1 });
    setQuarantineRoleStatus(container.db, { guildId, userId: '7', roleId: '10' }, 'removed');
    const { member, add } = stub();
    expect(await enforceAlwaysRoles(member, { removed: new Set(['10']) })).toEqual({
      added: ['12'],
      failures: [],
    });
    expect(add.mock.calls).toEqual([['12', 'always-role']]);
    // Once restored, it is an always-role like any other.
    endQuarantine(container.db, guildId, '7');
    expect((await enforceAlwaysRoles(member)).added).toEqual(['10']);
  });

  it('honors a quarantine begun while an earlier role grant was in flight', async () => {
    always('10', '12');
    const { member, add } = stub();
    add.mockImplementationOnce(async () => {
      beginQuarantine(container.db, { guildId, userId: '7', roleIds: ['12'], now: 1 });
      setQuarantineRoleStatus(container.db, { guildId, userId: '7', roleId: '12' }, 'removed');
    });
    expect((await enforceAlwaysRoles(member)).added).toEqual(['10']);
    expect(add.mock.calls).toEqual([['10', 'always-role']]);
  });

  it('skips held roles', async () => {
    always('10', '12');
    const { member, add } = stub({ held: ['10'] });
    expect(await enforceAlwaysRoles(member)).toEqual({ added: ['12'], failures: [] });
    expect(add.mock.calls).toEqual([['12', 'always-role']]);
  });

  it('rechecks settings and permissions after an awaited assignment', async () => {
    always('10', '12', '11');
    const { member, add, guildRoles } = stub();
    const changed = guildRoles.get('12');
    if (!changed) throw new Error('missing test role');
    add.mockImplementationOnce(async () => {
      guildRoles.set('12', {
        ...changed,
        permissions: { bitfield: PermissionFlagsBits.BanMembers },
      });
      removeAlwaysRole(container.db, guildId, '11');
    });
    expect(await enforceAlwaysRoles(member)).toEqual({
      added: ['10'],
      failures: [{ roleId: '12', reason: 'role has moderator permissions' }],
    });
    expect(add.mock.calls).toEqual([['10', 'always-role']]);
  });

  it('logs a restore once for the removed roles only', async () => {
    always('10', '12');
    const { member } = stub();
    await enforceAlwaysRoles(member, { removed: new Set(['10']) });
    await settle();
    expect(cards()).toHaveLength(1);
    expect(cards()[0]).toContain('Always-role restored');
    expect(cards()[0]).toContain('<@&10>');
    expect(cards()[0]).not.toContain('<@&12>');
  });

  it('does not add gone, dangerous or above-bot roles, and logs each once', async () => {
    always('11', '13', '99');
    const { member, add } = stub();
    const first = await enforceAlwaysRoles(member);
    expect(first.failures).toEqual([
      { roleId: '11', reason: 'That role is at or above my highest role.' },
      { roleId: '13', reason: 'role has moderator permissions' },
      { roleId: '99', reason: 'role no longer exists' },
    ]);
    expect((await enforceAlwaysRoles(member)).failures).toHaveLength(3);
    await settle();
    expect(add).not.toHaveBeenCalled();
    expect(cards()).toHaveLength(1);
    expect(cards()[0]).toContain('Always-role failed');
  });

  it('sends a failure to the config log only, not the mod log', async () => {
    setLogChannel(container.db, guildId, 'config', null, 2);
    always('99');
    const { member } = stub();
    expect((await enforceAlwaysRoles(member)).failures).toHaveLength(1);
    await settle();
    expect(send).not.toHaveBeenCalled();
  });

  it('reports a rejected add without throwing, and logs again after a recovery', async () => {
    always('10');
    const { member, add, held } = stub();
    add.mockRejectedValueOnce(new Error('Missing Permissions'));
    expect(await enforceAlwaysRoles(member, { removed: new Set(['10']) })).toEqual({
      added: [],
      failures: [{ roleId: '10', reason: 'Missing Permissions' }],
    });
    await settle();
    expect(cards()).toHaveLength(1);
    expect(cards()[0]).toContain('Missing Permissions');
    await enforceAlwaysRoles(member);
    held.clear();
    add.mockRejectedValueOnce(new Error('Missing Permissions'));
    await enforceAlwaysRoles(member);
    await settle();
    expect(cards()).toHaveLength(2);
  });

  it('carries on past a failing role and logs only the added ones as restored', async () => {
    always('10', '12');
    const { member, add } = stub();
    add.mockRejectedValueOnce(new Error('Unknown Role'));
    expect(await enforceAlwaysRoles(member, { removed: new Set(['10', '12']) })).toEqual({
      added: ['12'],
      failures: [{ roleId: '10', reason: 'Unknown Role' }],
    });
    await settle();
    const restored = cards().filter((c) => c.includes('Always-role restored'));
    expect(restored).toHaveLength(1);
    expect(restored[0]).toContain('<@&12>');
    expect(restored[0]).not.toContain('<@&10>');
    expect(cards().filter((c) => c.includes('Always-role failed'))).toHaveLength(1);
  });

  it('does not count a failed add towards the restore limit', async () => {
    always('10');
    const { member, add, held } = stub();
    const removed = new Set(['10']);
    add.mockRejectedValue(new Error('unavailable'));
    for (let i = 0; i < 6; i++) await enforceAlwaysRoles(member, { removed, now: i });
    add.mockImplementation(async (id: string) => {
      held.set(id, {});
    });
    expect((await enforceAlwaysRoles(member, { removed, now: 6 })).added).toEqual(['10']);
    await settle();
    expect(cards().filter((c) => c.includes('restore stopped'))).toHaveLength(0);
  });

  it('never throws', async () => {
    always('10');
    const member = { pending: false, user: { id: '7', bot: false }, guild: { id: guildId } };
    await expect(enforceAlwaysRoles(member as never)).resolves.toEqual({
      added: [],
      failures: [],
    });
    expect(container.logger.error).toHaveBeenCalled();
  });

  it('produces one restored card for two simultaneous calls', async () => {
    always('10');
    const { member, add } = stub();
    const removed = new Set(['10']);
    await Promise.all([
      enforceAlwaysRoles(member, { removed }),
      enforceAlwaysRoles(member, { removed }),
    ]);
    await settle();
    expect(add).toHaveBeenCalledTimes(1);
    expect(cards()).toHaveLength(1);
  });

  it('stops the event path after five restores, but not joins or the job', async () => {
    always('10');
    const { member, add, held } = stub();
    for (let i = 0; i < 7; i++) {
      held.clear();
      await enforceAlwaysRoles(member, { removed: new Set(['10']), now: i });
    }
    expect(add).toHaveBeenCalledTimes(5);
    // A later unrelated update must not sneak the role back.
    await enforceAlwaysRoles(member, { removed: new Set(), now: 8 });
    expect(add).toHaveBeenCalledTimes(5);
    await settle();
    expect(cards()).toHaveLength(6);
    expect(cards().filter((c) => c.includes('restore stopped'))).toHaveLength(1);
    // Calls without `removed` (join, hourly job) are not limited.
    await enforceAlwaysRoles(member, { now: 9 });
    expect(add).toHaveBeenCalledTimes(6);
  });
});
