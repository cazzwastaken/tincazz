import { container } from '@sapphire/framework';
import { Events, MessageFlags, PermissionFlagsBits, PermissionsBitField } from 'discord.js';
import * as fc from 'fast-check';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import { openDatabase } from '../src/db/index.js';
import { beginQuarantine } from '../src/features/antinuke/store.js';
import { startingBalance } from '../src/features/economy/config.js';
import { findWallet } from '../src/features/economy/wallets.js';
import {
  blockFromGiveaways,
  clearGiveawayRole,
  type GiveawayBlockKind,
  type GiveawaySettingsChange,
  giveawayBlockedIds,
  giveawayBlockLimits,
  giveawayBlocklist,
  giveawayPingRoleProblem,
  giveawaySettings,
  giveawaySettingsChangeText,
  setGiveawaySettings,
  unblockFromGiveaways,
} from '../src/features/giveaways/settings.js';
import { giveawayBlocklistText } from '../src/features/giveaways/settings-command.js';
import {
  entryOf,
  getGiveaway,
  giveawayWinnerIds,
  giveawayWinners,
  updateGiveaway,
} from '../src/features/giveaways/store.js';
import { settingsNeedsManageServer } from '../src/features/settings/cards.js';
import { setLogChannel } from '../src/features/settings/store.js';
import { buildSettingsView } from '../src/features/settings/view.js';
import { testDatabase } from './support/db.js';
import { testEnv } from './support/env.js';
import { enterAll, openGiveaway } from './support/giveaways.js';
import { makeChatInput, makeMe, makeUser } from './support/interaction.js';

describe('giveaway settings store', () => {
  it('starts at the defaults and returns the previous settings on each change', () => {
    const db = testDatabase();
    expect(giveawaySettings(db, '1')).toEqual({
      managerRoleId: null,
      pingRoleId: null,
      dmWinners: false,
      loyalty: false,
    });
    expect(
      setGiveawaySettings(db, '1', { managerRoleId: '5', dmWinners: true, loyalty: true }, 1),
    ).toEqual({
      managerRoleId: null,
      pingRoleId: null,
      dmWinners: false,
      loyalty: false,
    });
    expect(setGiveawaySettings(db, '1', { pingRoleId: '6' }, 2).managerRoleId).toBe('5');
    expect(giveawaySettings(db, '1')).toEqual({
      managerRoleId: '5',
      pingRoleId: '6',
      dmWinners: true,
      loyalty: true,
    });
    setGiveawaySettings(db, '1', { managerRoleId: null }, 3);
    expect(giveawaySettings(db, '1')).toEqual({
      managerRoleId: null,
      pingRoleId: '6',
      dmWinners: true,
      loyalty: true,
    });
    // Another server is untouched.
    expect(giveawaySettings(db, '2').pingRoleId).toBeNull();
  });

  it('writes nothing when no value changes', () => {
    const db = testDatabase();
    setGiveawaySettings(db, '1', { dmWinners: false, loyalty: false, managerRoleId: null }, 1);
    expect(db.$client.prepare('select count(*) as n from guild_settings').get()).toEqual({ n: 0 });
  });

  it('blocks members and roles idempotently, up to the limits, and lists them in order', () => {
    const db = testDatabase();
    expect(blockFromGiveaways(db, '1', 'user', '30')).toBe('added');
    expect(blockFromGiveaways(db, '1', 'user', '20')).toBe('added');
    expect(blockFromGiveaways(db, '1', 'user', '30')).toBe('exists');
    expect(blockFromGiveaways(db, '1', 'role', '30')).toBe('added');
    expect(giveawayBlockedIds(db, '1', 'user')).toEqual(['30', '20']);
    expect(giveawayBlocklist(db, '1')).toEqual({
      userIds: new Set(['30', '20']),
      roleIds: new Set(['30']),
    });
    expect(giveawayBlocklist(db, '2')).toEqual({ userIds: new Set(), roleIds: new Set() });
    for (let i = 1; i < giveawayBlockLimits.role; i++) blockFromGiveaways(db, '1', 'role', `r${i}`);
    expect(blockFromGiveaways(db, '1', 'role', 'one-too-many')).toBe('full');
    // A full list still answers `exists` for a role already on it.
    expect(blockFromGiveaways(db, '1', 'role', '30')).toBe('exists');
    expect(unblockFromGiveaways(db, '1', 'role', '30')).toBe(true);
    expect(unblockFromGiveaways(db, '1', 'role', '30')).toBe(false);
    expect(blockFromGiveaways(db, '1', 'role', 'one-too-many')).toBe('added');
  });

  it('matches a set model under any sequence of blocks and unblocks', async () => {
    const kind = fc.constantFrom<GiveawayBlockKind>('user', 'role');
    const op = fc.record({
      block: fc.boolean(),
      guild: fc.constantFrom('1', '2'),
      kind,
      id: fc.integer({ min: 0, max: 70 }).map(String),
    });
    await fc.assert(
      fc.property(fc.array(op, { maxLength: 200 }), (ops) => {
        const db = testDatabase();
        const model = new Map<string, string[]>();
        for (const { block, guild, kind, id } of ops) {
          const key = `${guild}:${kind}`;
          const list = model.get(key) ?? [];
          if (block) {
            const expected = list.includes(id)
              ? 'exists'
              : list.length >= giveawayBlockLimits[kind]
                ? 'full'
                : 'added';
            expect(blockFromGiveaways(db, guild, kind, id)).toBe(expected);
            if (expected === 'added') list.push(id);
          } else {
            const at = list.indexOf(id);
            expect(unblockFromGiveaways(db, guild, kind, id)).toBe(at >= 0);
            if (at >= 0) list.splice(at, 1);
          }
          model.set(key, list);
        }
        for (const guild of ['1', '2']) {
          for (const k of ['user', 'role'] as const) {
            const list = model.get(`${guild}:${k}`) ?? [];
            expect(giveawayBlockedIds(db, guild, k)).toEqual(list);
            expect(list.length).toBeLessThanOrEqual(giveawayBlockLimits[k]);
          }
          const { userIds, roleIds } = giveawayBlocklist(db, guild);
          expect([...userIds].sort()).toEqual([...(model.get(`${guild}:user`) ?? [])].sort());
          expect([...roleIds].sort()).toEqual([...(model.get(`${guild}:role`) ?? [])].sort());
        }
      }),
      { numRuns: 60 },
    );
  });

  it('clears a deleted role from the manager, ping and blocked roles, and only that role', () => {
    const db = testDatabase();
    setGiveawaySettings(db, '1', { managerRoleId: '5', pingRoleId: '5', dmWinners: true }, 1);
    blockFromGiveaways(db, '1', 'role', '5');
    blockFromGiveaways(db, '1', 'role', '6');
    // A member with the same ID as the role stays blocked.
    blockFromGiveaways(db, '1', 'user', '5');
    expect(clearGiveawayRole(db, '1', '7', 2)).toEqual([]);
    expect(clearGiveawayRole(db, '1', '5', 2)).toEqual(['manager', 'ping', 'blocked']);
    expect(giveawaySettings(db, '1')).toEqual({
      managerRoleId: null,
      pingRoleId: null,
      dmWinners: true,
      loyalty: false,
    });
    expect(giveawayBlockedIds(db, '1', 'role')).toEqual(['6']);
    expect(giveawayBlockedIds(db, '1', 'user')).toEqual(['5']);
    expect(clearGiveawayRole(db, '1', '5', 3)).toEqual([]);
  });

  it('flags a deleted ping role, or one it cannot mention', () => {
    expect(giveawayPingRoleProblem(undefined, true)).toBe('role no longer exists');
    expect(giveawayPingRoleProblem({ mentionable: false }, false)).toContain(
      'Allow anyone to @mention this role',
    );
    expect(giveawayPingRoleProblem({ mentionable: false }, true)).toBeUndefined();
    expect(giveawayPingRoleProblem({ mentionable: true }, false)).toBeUndefined();
  });

  it('describes every change for the config log, starting with the actor', () => {
    const changes: GiveawaySettingsChange[] = [
      { kind: 'manager_role', roleId: '5', previousRoleId: '4' },
      { kind: 'manager_role', roleId: null, previousRoleId: '5' },
      { kind: 'ping_role', roleId: '6', previousRoleId: null },
      { kind: 'ping_role', roleId: null, previousRoleId: '6' },
      { kind: 'dm_winners', enabled: true },
      { kind: 'dm_winners', enabled: false },
      { kind: 'loyalty', enabled: true },
      { kind: 'loyalty', enabled: false },
      { kind: 'blocked', target: 'user', id: '7' },
      { kind: 'unblocked', target: 'role', id: '8' },
    ];
    const titles = new Set<string>();
    for (const change of changes) {
      const { title, lines } = giveawaySettingsChangeText(change, '<@9>');
      titles.add(title);
      expect(lines[0]?.startsWith('<@9> ')).toBe(true);
    }
    expect(titles.size).toBe(changes.length);
    expect(
      giveawaySettingsChangeText({ kind: 'manager_role', roleId: '5', previousRoleId: '4' }, '<@9>')
        .lines,
    ).toContain('Previously <@&4>');
    expect(
      giveawaySettingsChangeText({ kind: 'blocked', target: 'user', id: '7' }, '<@9>').lines[0],
    ).toContain('<@7>');
    expect(
      giveawaySettingsChangeText({ kind: 'unblocked', target: 'role', id: '8' }, '<@9>').lines[0],
    ).toContain('<@&8>');
  });

  it('lists a full blocklist within one message', () => {
    const users = Array.from({ length: giveawayBlockLimits.user }, (_, i) =>
      String(10n ** 19n + BigInt(i)),
    );
    const roles = Array.from({ length: giveawayBlockLimits.role }, (_, i) =>
      String(10n ** 19n + BigInt(i)),
    );
    const text = giveawayBlocklistText(users, roles);
    expect(text.length).toBeLessThanOrEqual(4000);
    expect(text).toContain(`**Members (50/50):** <@${users[0]}>`);
    expect(text).toContain(`**Roles (25/25):** <@&${roles[0]}>`);
    expect(giveawayBlocklistText([], [])).toContain('**Members (0/50):** none');
  });
});

describe('/settings giveaways', () => {
  let client: ReturnType<typeof createClient>;
  let send: ReturnType<typeof vi.fn>;

  beforeAll(async () => {
    client = createClient(testEnv);
    await client.stores.load();
  });

  beforeEach(() => {
    container.db = openDatabase(':memory:');
    container.logger = { warn: vi.fn(), info: vi.fn(), error: vi.fn() } as never;
    send = vi.fn(async (_message: unknown) => ({}));
    client.channels.cache.set('50', { id: '50', isSendable: () => true, send } as never);
    setLogChannel(container.db, '2', 'config', '50', 1);
  });

  const role = (id: string, extra: Record<string, unknown> = {}) => ({
    id,
    managed: false,
    mentionable: true,
    ...extra,
  });

  async function run(
    sub: string,
    options: Record<string, unknown> = {},
    {
      permissions = PermissionsBitField.All,
      botBits = 0n,
      roles = new Map<string, unknown>(),
    }: { permissions?: bigint; botBits?: bigint; roles?: Map<string, unknown> } = {},
  ) {
    const me = { ...makeMe(), permissions: new PermissionsBitField(botBits) };
    const interaction = makeChatInput(client, {
      commandName: 'settings',
      userId: '9',
      subcommandGroup: 'giveaways',
      subcommand: sub,
      options,
      permissions,
      guild: {
        id: '2',
        ownerId: '0',
        channels: { cache: new Map() },
        roles: { cache: roles },
        members: { me, cache: new Map(), fetch: async () => null },
      },
    });
    client.emit(Events.InteractionCreate, interaction as never);
    await new Promise((resolve) => setTimeout(resolve, 50));
    const [reply] = interaction.reply.mock.calls[0] as unknown as [{ flags: number }];
    expect(reply.flags & MessageFlags.Ephemeral).toBeTruthy();
    return JSON.stringify(reply);
  }

  const logs = () => JSON.stringify(send.mock.calls);

  it('sets the manager role, ping role and winner DMs, logging each change', async () => {
    const text = await run('set', {
      'manager-role': role('5'),
      'ping-role': role('6'),
      'dm-winners': true,
      loyalty: true,
    });
    expect(text).toContain('Members with <@&5> can host and manage giveaways');
    expect(text).toContain('New giveaways ping <@&6>');
    expect(text).toContain('Winners also get a DM');
    expect(text).toContain('The loyalty bonus is on by default');
    expect(giveawaySettings(container.db, '2')).toEqual({
      managerRoleId: '5',
      pingRoleId: '6',
      dmWinners: true,
      loyalty: true,
    });
    expect(logs()).toContain('Giveaway manager role set');
    expect(logs()).toContain('Giveaway ping role set');
    expect(logs()).toContain('Giveaway winner DMs on');
    expect(logs()).toContain('Giveaway loyalty bonus on');

    expect(await run('set', { 'manager-role': role('5') })).toContain('already the settings');
    // Only the changed value is reported and logged.
    send.mockClear();
    const changed = await run('set', { 'manager-role': role('5'), 'dm-winners': false });
    expect(changed).toContain('Winners no longer get a DM');
    expect(changed).not.toContain('<@&5>');
    expect(logs()).toContain('Giveaway winner DMs off');
    expect(logs()).not.toContain('manager role');
    expect(logs()).not.toContain('loyalty');

    send.mockClear();
    expect(await run('set', { loyalty: false })).toContain('The loyalty bonus is off by default');
    expect(giveawaySettings(container.db, '2').loyalty).toBe(false);
    expect(logs()).toContain('Giveaway loyalty bonus off');
    expect(await run('set', { loyalty: false })).toContain('already the settings');

    expect(await run('set')).toContain('Pick at least one');
  });

  it('refuses @everyone and integration roles as the manager role, writing nothing', async () => {
    expect(await run('set', { 'manager-role': role('2'), 'dm-winners': true })).toContain(
      'not @everyone',
    );
    expect(await run('set', { 'manager-role': role('5', { managed: true }) })).toContain(
      'bot or integration',
    );
    expect(giveawaySettings(container.db, '2')).toEqual({
      managerRoleId: null,
      pingRoleId: null,
      dmWinners: false,
      loyalty: false,
    });
  });

  it('refuses a ping role it cannot mention, unless it has Mention Everyone', async () => {
    const quiet = role('6', { mentionable: false });
    expect(await run('set', { 'ping-role': quiet })).toContain(
      'Allow anyone to @mention this role',
    );
    expect(await run('set', { 'ping-role': role('2') })).toContain('never ping @everyone');
    expect(giveawaySettings(container.db, '2').pingRoleId).toBeNull();
    expect(
      await run('set', { 'ping-role': quiet }, { botBits: PermissionFlagsBits.MentionEveryone }),
    ).toContain('New giveaways ping <@&6>');
    expect(giveawaySettings(container.db, '2').pingRoleId).toBe('6');
  });

  it('clears the manager or ping role, and says when there is none', async () => {
    expect(await run('clear', { setting: 'manager-role' })).toContain('no giveaway manager role');
    setGiveawaySettings(container.db, '2', { managerRoleId: '5', pingRoleId: '6' }, 1);
    expect(await run('clear', { setting: 'manager-role' })).toContain(
      'Cleared the giveaway manager role',
    );
    expect(giveawaySettings(container.db, '2')).toMatchObject({
      managerRoleId: null,
      pingRoleId: '6',
    });
    expect(await run('clear', { setting: 'ping-role' })).toContain(
      'Cleared the giveaway ping role',
    );
    expect(giveawaySettings(container.db, '2').pingRoleId).toBeNull();
    expect(logs()).toContain('Giveaway manager role cleared');
    expect(logs()).toContain('Giveaway ping role cleared');
  });

  it('blocks and unblocks a member or a role, and lists them', async () => {
    const user = makeUser('7');
    expect(await run('block', { user })).toContain("<@7> is blocked: they can't enter or win");
    expect(await run('block', { user })).toContain('already blocked');
    expect(await run('block', { role: role('8') })).toContain("Members with <@&8> can't enter");
    expect(giveawayBlocklist(container.db, '2')).toEqual({
      userIds: new Set(['7']),
      roleIds: new Set(['8']),
    });
    expect(logs()).toContain('Giveaway block added');

    const list = await run('blocked');
    expect(list).toContain('**Members (1/50):** <@7>');
    expect(list).toContain('**Roles (1/25):** <@&8>');

    expect(await run('unblock', { role: role('8') })).toContain('can enter giveaways again');
    expect(await run('unblock', { role: role('8') })).toContain("isn't blocked");
    expect(logs()).toContain('Giveaway block lifted');
    expect(giveawayBlockedIds(container.db, '2', 'role')).toEqual([]);
  });

  it("takes a blocked member out of running giveaways, so a drop that fills later can't pay them", async () => {
    const db = container.db;
    const far = 10 ** 15;
    const classic = openGiveaway(db, '2', '60', 'm1', 'Nitro', '1', far, 1);
    const drop = openGiveaway(db, '2', '60', 'm2', 'Coins', '1', far, 1, {
      kind: 'drop',
      winnerCount: 2,
    });
    for (const row of [classic, drop]) updateGiveaway(db, row, { nextSyncAt: far });
    enterAll(db, classic, ['7', '20'], 2);
    expect(enterAll(db, drop, ['7'], 2)[0]).toMatchObject({ kind: 'entered', ended: false });
    // A role no cached member holds removes nothing.
    expect(await run('block', { role: role('8') })).not.toContain('running giveaway');

    const before = Date.now();
    expect(await run('block', { user: makeUser('7') })).toContain(
      '<@7> is blocked and removed from 2 running giveaways',
    );
    for (const row of [classic, drop]) {
      expect(entryOf(db, row, '7')).toBeUndefined();
      const synced = getGiveaway(db, '2', row.id)?.nextSyncAt ?? far;
      expect(synced).toBeGreaterThanOrEqual(before);
      expect(synced).toBeLessThan(far);
    }
    expect(entryOf(db, classic, '20')).toBeDefined();
    expect(logs()).toContain('Giveaway block added');
    // Blocking again finds nothing more to remove.
    expect(await run('block', { user: makeUser('7') })).not.toContain('running giveaway');

    enterAll(db, drop, ['21', '22'], 3);
    expect(getGiveaway(db, '2', drop.id)?.status).toBe('ended');
    expect(giveawayWinnerIds(giveawayWinners(db, '2', drop.id))).toEqual(['21', '22']);
  });

  it("takes cached holders of a blocked role out of running giveaways, so a drop can't pay them", async () => {
    const db = container.db;
    const far = 10 ** 15;
    const drop = openGiveaway(db, '2', '60', 'm2', 'Coins', '1', far, 1, {
      kind: 'drop',
      winnerCount: 2,
      coinPrize: 100,
    });
    const classic = openGiveaway(db, '2', '60', 'm1', 'Nitro', '1', far, 1);
    updateGiveaway(db, drop, { nextSyncAt: far });
    // 7 holds the role and is cached; 30 holds it too but is not cached.
    enterAll(db, drop, ['7'], 2);
    enterAll(db, classic, ['7', '30'], 2);
    const blocked = { ...role('8'), members: new Map([['7', {}]]) };

    const before = Date.now();
    const text = await run('block', { role: blocked }, { roles: new Map([['8', blocked]]) });
    expect(text).toContain('Classic giveaways check the role again at the draw');
    expect(text).toContain('removed from 2 running giveaways');
    expect(entryOf(db, drop, '7')).toBeUndefined();
    expect(entryOf(db, classic, '7')).toBeUndefined();
    // Documented limit: an uncached holder's entry stays until the draw checks it.
    expect(entryOf(db, classic, '30')).toBeDefined();
    const synced = getGiveaway(db, '2', drop.id)?.nextSyncAt ?? far;
    expect(synced).toBeGreaterThanOrEqual(before);
    expect(synced).toBeLessThan(far);

    enterAll(db, drop, ['21', '22'], 3);
    expect(getGiveaway(db, '2', drop.id)?.status).toBe('ended');
    expect(giveawayWinnerIds(giveawayWinners(db, '2', drop.id))).toEqual(['21', '22']);
    // Winners are paid (on top of a new wallet's starting coins); the blocked holder gets nothing.
    expect(findWallet(db, '2', '7')).toBeUndefined();
    for (const winner of ['21', '22']) {
      expect(findWallet(db, '2', winner)?.balance).toBe(startingBalance + 100);
    }
  });

  it('refuses bots, @everyone, both targets or none, and a full list', async () => {
    expect(await run('block', { user: makeUser('7', true) })).toContain('Bots never enter');
    expect(await run('block', { role: role('2') })).toContain('@everyone');
    expect(await run('block', { user: makeUser('7'), role: role('8') })).toContain('one at a time');
    expect(await run('block')).toContain('Pick a member');
    for (let i = 0; i < giveawayBlockLimits.user; i++) {
      blockFromGiveaways(container.db, '2', 'user', `u${i}`);
    }
    expect(await run('block', { user: makeUser('7') })).toContain('at most 50 members');
    expect(giveawayBlockedIds(container.db, '2', 'user')).not.toContain('7');
  });

  it('needs Manage Server, and refuses changes but not the list during a quarantine', async () => {
    expect(await run('block', { user: makeUser('7') }, { permissions: 0n })).toContain(
      settingsNeedsManageServer,
    );
    beginQuarantine(container.db, { guildId: '2', userId: '9', roleIds: [], now: 1 });
    expect(await run('block', { user: makeUser('7') })).toContain('Anti-nuke quarantined you');
    expect(giveawayBlockedIds(container.db, '2', 'user')).toEqual([]);
    expect(await run('blocked')).toContain('Giveaway blocklist');
  });

  it('shows the settings and their problems in /settings show', async () => {
    setGiveawaySettings(container.db, '2', { managerRoleId: '5', pingRoleId: '6' }, 1);
    blockFromGiveaways(container.db, '2', 'role', '8');
    const guild = {
      id: '2',
      ownerId: '0',
      roles: { cache: new Map([['6', { id: '6', mentionable: false }]]) },
      channels: { cache: new Map() },
      members: { me: { ...makeMe(), permissions: new PermissionsBitField(0n) }, cache: new Map() },
    };
    const view = buildSettingsView(container.db, guild as never, '2').giveaways;
    expect(view).toEqual({
      managerRoleId: '5',
      managerProblem: 'role no longer exists',
      pingRoleId: '6',
      pingProblem: giveawayPingRoleProblem({ mentionable: false }, false),
      dmWinners: false,
      loyalty: false,
      blockedUsers: 0,
      blockedRoleIds: ['8'],
    });
    const overview = await runShow(client);
    expect(overview).toContain('Giveaway manager role <@&5>: role no longer exists');
    expect(overview).toContain('**Giveaways:** managers <@&5>, pings <@&6>, 1 blocked');
  });

  async function runShow(c: ReturnType<typeof createClient>) {
    const interaction = makeChatInput(c, {
      commandName: 'settings',
      userId: '9',
      subcommand: 'show',
      guild: {
        id: '2',
        ownerId: '0',
        channels: { cache: new Map() },
        roles: { cache: new Map([['6', { id: '6', mentionable: true }]]) },
        members: { me: makeMe(), cache: new Map(), fetch: async () => null },
      },
    });
    c.emit(Events.InteractionCreate, interaction as never);
    await new Promise((resolve) => setTimeout(resolve, 50));
    return JSON.stringify(interaction.reply.mock.calls[0]);
  }

  it('clears a deleted role from the settings and logs it', async () => {
    setGiveawaySettings(container.db, '2', { managerRoleId: '5', pingRoleId: '6' }, 1);
    blockFromGiveaways(container.db, '2', 'role', '6');
    client.emit(Events.GuildRoleDelete, { id: '6', guild: { id: '2' } } as never);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(giveawaySettings(container.db, '2')).toMatchObject({
      managerRoleId: '5',
      pingRoleId: null,
    });
    expect(giveawayBlockedIds(container.db, '2', 'role')).toEqual([]);
    expect(logs()).toContain('Giveaway ping role <@&6>');
    expect(logs()).toContain('Giveaway blocked role <@&6>');
  });
});
