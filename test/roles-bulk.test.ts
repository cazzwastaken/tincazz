import { container } from '@sapphire/framework';
import { PermissionFlagsBits } from 'discord.js';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import { beginQuarantine, setQuarantineRoleStatus } from '../src/features/antinuke/store.js';
import {
  addAlwaysRole,
  type BulkRun,
  isRunActive,
  queueRetroRun,
  removeAlwaysRole,
  startRoleRun,
  whenRunsIdle,
} from '../src/features/roles/index.js';
import { rememberScreening } from '../src/features/settings/screening-store.js';
import { testEnv } from './support/env.js';
import { resetRoleWorld, roleGuild, settle } from './support/roles.js';

let client: ReturnType<typeof createClient>;
let send: ReturnType<typeof resetRoleWorld>;
let guildSeq = 200;
let guildId: string;
let world: ReturnType<typeof roleGuild>;

beforeAll(() => {
  client = createClient(testEnv);
});

beforeEach(() => {
  // Runs are module state: one guild per test.
  guildId = String(guildSeq++);
  send = resetRoleWorld(client, guildId);
  world = roleGuild(guildId);
});

const run = (over: Partial<BulkRun> = {}): BulkRun => ({
  guild: world.guild,
  roleId: '10',
  action: 'add',
  target: 'both',
  actorId: '9',
  retro: false,
  ...over,
});

async function finished(): Promise<string[]> {
  await whenRunsIdle(guildId);
  await settle();
  return send.mock.calls.map((call) => JSON.stringify(call[0])).filter((c) => /finished/.test(c));
}

const counts = (changed: number, skipped: number, failed: number) =>
  `Changed: ${changed}, skipped: ${skipped}, failed: ${failed}`;

describe('startRoleRun', () => {
  it.each([
    ['humans', ['1'], counts(1, 1, 0)],
    ['bots', ['3'], counts(1, 1, 0)],
    ['both', ['1', '3'], counts(2, 2, 0)],
  ] as const)('adds to %s one id at a time and counts', async (target, changed, line) => {
    const all = [
      world.join('1'),
      world.join('2', { held: ['10'] }),
      world.join('3', { bot: true }),
      world.join('4', { bot: true, held: ['10'] }),
    ];
    expect(startRoleRun(run({ target }))).toBe('started');
    const cards = await finished();
    expect(cards).toHaveLength(1);
    expect(cards[0]).toContain(line);
    // Only the finished card: a run that starts is routine.
    expect(send.mock.calls).toHaveLength(1);
    const added = all.filter((m) => m.roles.add.mock.calls.length > 0);
    expect(added.map((m) => m.user.id)).toEqual(changed);
    expect(added[0]?.roles.add.mock.calls).toEqual([['10', 'role command by 9']]);
  });

  it('removes only held roles', async () => {
    const holder = world.join('1', { held: ['10'] });
    const other = world.join('2');
    startRoleRun(run({ action: 'remove' }));
    expect((await finished())[0]).toContain(counts(1, 1, 0));
    expect(holder.roles.remove.mock.calls).toEqual([['10', 'role command by 9']]);
    expect(other.roles.remove).not.toHaveBeenCalled();
  });

  it('is busy while a run is going, and free afterwards', async () => {
    startRoleRun(run());
    expect(isRunActive(guildId)).toBe(true);
    expect(startRoleRun(run())).toBe('busy');
    await whenRunsIdle(guildId);
    expect(isRunActive(guildId)).toBe(false);
    expect(startRoleRun(run())).toBe('started');
    await whenRunsIdle(guildId);
  });

  it('counts a rejected change as failed and carries on', async () => {
    world.join('1').roles.add.mockRejectedValue(new Error('Unknown Member'));
    const next = world.join('2');
    startRoleRun(run());
    expect((await finished())[0]).toContain(counts(1, 0, 1));
    expect(next.roles.add).toHaveBeenCalledTimes(1);
  });

  it('does not fetch the members when the run cannot start', async () => {
    world.roles.delete('10');
    startRoleRun(run());
    expect((await finished())[0]).toContain('Stopped: role no longer exists');
    expect(world.fetch).not.toHaveBeenCalled();
  });

  it('finishes with a reason when the fetch fails, and frees the guild', async () => {
    world.fetch.mockRejectedValueOnce(new Error('timeout'));
    startRoleRun(run());
    expect((await finished())[0]).toContain('Stopped: could not fetch the member list');
    expect(startRoleRun(run())).toBe('started');
    await whenRunsIdle(guildId);
  });

  const role = () => world.roles.get('10') as NonNullable<ReturnType<typeof world.roles.get>>;
  it.each<[string, Partial<BulkRun>, () => void, string]>([
    ['the role is deleted', {}, () => world.roles.delete('10'), 'role no longer exists'],
    [
      'the role moves above the bot',
      {},
      () => {
        role().position = 20;
      },
      'at or above my highest role',
    ],
    [
      'the role gains a moderator permission',
      {},
      () => {
        role().permissions.bitfield = PermissionFlagsBits.BanMembers;
      },
      'role has moderator permissions',
    ],
    [
      'a role being removed becomes an always-role',
      { action: 'remove', target: 'bots' },
      () => addAlwaysRole(container.db, guildId, '10', 1),
      'role is now an always-role',
    ],
  ])('stops when %s', async (_name, over, change, reason) => {
    const bot = over.target === 'bots';
    const action = over.action ?? 'add';
    const held = action === 'remove' ? ['10'] : [];
    const first = world.join('1', { bot, held });
    const second = world.join('2', { bot, held });
    first.roles[action].mockImplementation(async () => {
      change();
    });
    startRoleRun(run(over));
    const [card] = await finished();
    expect(card).toContain(counts(1, 0, 0));
    expect(card).toContain(reason);
    expect(second.roles[action]).not.toHaveBeenCalled();
  });
});

describe('queueRetroRun', () => {
  it('runs after the active run, keeping the guild busy', async () => {
    addAlwaysRole(container.db, guildId, '12', 1);
    const member = world.join('1');
    startRoleRun(run());
    expect(queueRetroRun(world.guild, '12', '9')).toBe('queued');
    expect(startRoleRun(run())).toBe('busy');
    await whenRunsIdle(guildId);
    expect(member.roles.add.mock.calls.map((call) => call[0])).toEqual(['10', '12']);
  });

  it('does not queue a second pass for a role still waiting', async () => {
    addAlwaysRole(container.db, guildId, '10', 1);
    addAlwaysRole(container.db, guildId, '12', 2);
    const member = world.join('1');
    startRoleRun(run());
    expect(queueRetroRun(world.guild, '12', '9')).toBe('queued');
    expect(queueRetroRun(world.guild, '12', '9')).toBe('queued');
    expect(queueRetroRun(world.guild, '10', '9')).toBe('queued');
    await whenRunsIdle(guildId);
    expect(member.roles.add.mock.calls.map((call) => call[0])).toEqual(['10', '12', '10']);
  });

  it('queues another pass once the earlier one has started', async () => {
    addAlwaysRole(container.db, guildId, '10', 1);
    const member = world.join('1');
    member.roles.add.mockImplementationOnce(async () => {
      expect(queueRetroRun(world.guild, '10', '9')).toBe('queued');
    });
    queueRetroRun(world.guild, '10', '9');
    await whenRunsIdle(guildId);
    expect(member.roles.add).toHaveBeenCalledTimes(2);
  });

  it('adds to screened humans only', async () => {
    addAlwaysRole(container.db, guildId, '10', 1);
    const human = world.join('1');
    const bot = world.join('2', { bot: true });
    const pending = world.join('3', { pending: true });
    expect(queueRetroRun(world.guild, '10', '9')).toBe('started');
    expect((await finished())[0]).toContain(counts(1, 0, 0));
    expect(human.roles.add.mock.calls).toEqual([['10', 'always-role']]);
    expect(bot.roles.add).not.toHaveBeenCalled();
    expect(pending.roles.add).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    'rechecks gate and quarantine holds during the pass (retroactive: %s)',
    async (retro) => {
      const first = world.join('1');
      const waiting = Object.assign(world.join('2'), { id: '2', joinedTimestamp: 42 });
      Object.assign(waiting.guild.members, { cache: new Map([[waiting.id, waiting]]) });
      const quarantined = world.join('3');
      const other = world.join('4');
      first.roles.add.mockImplementationOnce(async () => {
        rememberScreening(waiting as never, true);
        beginQuarantine(container.db, { guildId, userId: '3', roleIds: ['10'], now: 2 });
        setQuarantineRoleStatus(container.db, { guildId, userId: '3', roleId: '10' }, 'removed');
      });
      if (retro) {
        addAlwaysRole(container.db, guildId, '10', 1);
        queueRetroRun(world.guild, '10', '9');
      } else {
        startRoleRun(run());
      }
      expect((await finished())[0]).toContain(retro ? counts(2, 2, 0) : counts(4, 0, 0));
      expect(waiting.roles.add).toHaveBeenCalledTimes(retro ? 0 : 1);
      expect(quarantined.roles.add).toHaveBeenCalledTimes(retro ? 0 : 1);
      expect(other.roles.add).toHaveBeenCalledOnce();
    },
  );

  it('stops when the always-role setting is removed', async () => {
    addAlwaysRole(container.db, guildId, '10', 1);
    world.join('1').roles.add.mockImplementation(async () => {
      removeAlwaysRole(container.db, guildId, '10');
    });
    const second = world.join('2');
    queueRetroRun(world.guild, '10', '9');
    expect((await finished())[0]).toContain('role is no longer an always-role');
    expect(second.roles.add).not.toHaveBeenCalled();
  });

  it('stops a staff run once its starter is quarantined', async () => {
    world.join('1').roles.add.mockImplementation(async () => {
      beginQuarantine(container.db, { guildId, userId: '9', roleIds: [], now: 1 });
    });
    const second = world.join('2');
    startRoleRun(run({ target: 'humans' }));
    expect((await finished())[0]).toContain('started by a member anti-nuke quarantined');
    expect(second.roles.add).not.toHaveBeenCalled();
  });

  it('uses the always-role audit reason without an actor', async () => {
    const member = world.join('1');
    startRoleRun(run({ actorId: undefined }));
    await whenRunsIdle(guildId);
    expect(member.roles.add.mock.calls).toEqual([['10', 'always-role']]);
    expect(vi.mocked(container.logger.error)).not.toHaveBeenCalled();
  });
});
