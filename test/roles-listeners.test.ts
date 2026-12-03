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
      members: { me: { roles: { highest: { position: 10 } }, permissions: { has: () => true } } },
    },
    roles: { cache: new Map(held.map((id) => [id, {}])), add },
    fetch: vi.fn(async (_force?: boolean): Promise<unknown> => raw),
  };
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

it('refreshes the member after auto-roles so the join add keeps them', async () => {
  addAutoRole(container.db, guildId, '12', 'member', 1);
  const { member, raw, add } = stub();
  const fresh = stub(['12']);
  raw.fetch.mockResolvedValue(fresh.member);
  client.emit(Events.GuildMemberAdd, member);
  await settle();
  expect(add).toHaveBeenCalledWith(['12'], 'auto-role');
  expect(raw.fetch).toHaveBeenCalledWith(true);
  expect(fresh.add).toHaveBeenCalledWith('10', 'always-role');
});

it('still handles the join when the refresh fails', async () => {
  addAutoRole(container.db, guildId, '12', 'member', 1);
  const { member, raw, add } = stub();
  raw.fetch.mockRejectedValue(new Error('unavailable'));
  client.emit(Events.GuildMemberAdd, member);
  await settle();
  expect(add).toHaveBeenCalledWith(['12'], 'auto-role');
  expect(add).toHaveBeenCalledWith('10', 'always-role');
  expect(container.logger.error).not.toHaveBeenCalled();
});

it('waits on join for a pending member', async () => {
  const { member, raw, add } = stub();
  raw.pending = true;
  client.emit(Events.GuildMemberAdd, member);
  await settle();
  expect(add).not.toHaveBeenCalled();
});

it('clears a deleted always-role and logs it without any auto-role', async () => {
  client.emit(Events.GuildRoleDelete, { id: '10', guild: { id: guildId } } as never);
  await settle();
  expect(alwaysRoleIds(container.db, guildId)).toEqual([]);
  expect(cards()).toHaveLength(1);
  expect(cards()[0]).toContain('Always-role <@&10>');
  expect(cards()[0]).toContain('role was deleted (no longer an always-role)');
});
