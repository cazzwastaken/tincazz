import { container } from '@sapphire/framework';
import { Events } from 'discord.js';
import { beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import { openDatabase } from '../src/db/index.js';
import { addAlwaysRole, alwaysRoleIds } from '../src/features/roles/index.js';
import { addAutoRole, setLogChannel } from '../src/features/settings/store.js';
import { testEnv } from './support/env.js';

let client: ReturnType<typeof createClient>;
let send: ReturnType<typeof vi.fn>;
let guildSeq = 200;
let guildId: string;

beforeAll(async () => {
  client = createClient(testEnv);
  await client.stores.load();
});

beforeEach(() => {
  guildId = String(guildSeq++);
  container.db = openDatabase(':memory:');
  container.logger = { warn: vi.fn(), info: vi.fn(), error: vi.fn() } as never;
  send = vi.fn(async () => ({}));
  client.channels.cache.set('50', { id: '50', isSendable: () => true, send } as never);
  setLogChannel(container.db, guildId, 'mod', '50', 1);
  addAlwaysRole(container.db, guildId, '10', 1);
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 50));
const cards = () => send.mock.calls.map((call) => JSON.stringify(call[0]));

function stub(held: string[] = [], partial = false) {
  const roles = new Map(
    ['10', '12'].map((id) => [
      id,
      { id, guild: { id: guildId }, position: 2, managed: false, permissions: { bitfield: 0n } },
    ]),
  );
  const add = vi.fn(async (_id: string, _reason: string) => {});
  const raw = {
    id: '7',
    partial,
    pending: false,
    joinedTimestamp: 42,
    user: { id: '7', bot: false },
    guild: {
      id: guildId,
      roles: { cache: roles },
      members: {
        cache: new Map<string, unknown>(),
        me: { roles: { highest: { position: 10 } }, permissions: { has: () => true } },
      },
    },
    roles: { cache: new Map(held.map((id) => [id, {}])), add },
  };
  raw.guild.members.cache.set(raw.id, raw);
  return { member: raw as never, raw, add };
}

const update = (oldMember: unknown, newMember: unknown) =>
  client.emit(Events.GuildMemberUpdate, oldMember as never, newMember as never);

it('adds silently when the old member is partial', async () => {
  const { member, add } = stub();
  update(stub(['10'], true).member, member);
  await settle();
  expect(add).toHaveBeenCalledWith('10', 'always-role');
  expect(send).not.toHaveBeenCalled();
});

it('restores a removed role and logs it', async () => {
  const { member, add } = stub();
  update(stub(['10']).member, member);
  await settle();
  expect(add).toHaveBeenCalledWith('10', 'always-role');
  expect(cards()).toHaveLength(1);
  expect(cards()[0]).toContain('Always-role restored');
});

it('does nothing on a nickname-only update', async () => {
  const { member, add } = stub(['10']);
  update(stub(['10']).member, member);
  await settle();
  expect(add).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

it('gives always-roles on join', async () => {
  const { member, add } = stub();
  client.emit(Events.GuildMemberAdd, member);
  await settle();
  expect(add).toHaveBeenCalledWith('10', 'always-role');
});

it('gives both kinds of roles on join without replacing the role list', async () => {
  addAutoRole(container.db, guildId, '12', 'member', 1);
  const { member, add } = stub();
  client.emit(Events.GuildMemberAdd, member);
  await settle();
  expect(add.mock.calls).toEqual([
    ['12', 'auto-role'],
    ['10', 'always-role'],
  ]);
});

it('keeps auto-roles and always-roles assigned by overlapping screening listeners', async () => {
  addAutoRole(container.db, guildId, '12', 'member', 1);
  const previous = stub();
  previous.raw.pending = true;
  const { member, add } = stub();
  const assigned = new Set<string>();
  add.mockImplementation(async (role, reason) => {
    if (reason === 'auto-role') await vi.waitFor(() => expect(assigned.has('10')).toBe(true));
    if (Array.isArray(role)) {
      // Discord applies the full cached list for an array. Simulate a cache that hasn't seen the PUT.
      assigned.clear();
      for (const id of role) assigned.add(id);
    } else {
      assigned.add(role);
    }
  });
  update(previous.member, member);
  await vi.waitFor(() => expect(assigned).toEqual(new Set(['10', '12'])));
});

it('waits on join for a pending member', async () => {
  const { member, raw, add } = stub();
  raw.pending = true;
  client.emit(Events.GuildMemberAdd, member);
  await settle();
  expect(add).not.toHaveBeenCalled();
});

it('clears a deleted always-role and logs it without any auto-role', async () => {
  const configSend = vi.fn(async () => ({}));
  client.channels.cache.set('51', { id: '51', isSendable: () => true, send: configSend } as never);
  setLogChannel(container.db, guildId, 'config', '51', 1);
  client.emit(Events.GuildRoleDelete, { id: '10', guild: { id: guildId } } as never);
  await settle();
  expect(alwaysRoleIds(container.db, guildId)).toEqual([]);
  expect(send).not.toHaveBeenCalled();
  expect(configSend).toHaveBeenCalledTimes(1);
  const notice = JSON.stringify(configSend.mock.calls[0]);
  expect(notice).toContain('Always-role <@&10>');
  expect(notice).toContain('role was deleted (no longer an always-role)');
});
