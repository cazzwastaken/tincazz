import { ComponentType, Events, PermissionFlagsBits, RESTJSONErrorCodes } from 'discord.js';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import type { Db } from '../src/db/index.js';
import { antinukeQuarantines } from '../src/db/schema.js';
import { gateChannelConflict, gateRoleProblem } from '../src/features/gate/checks.js';
import { setJoinGate } from '../src/features/gate/store.js';
import { setGiveawaySettings } from '../src/features/giveaways/settings.js';
import { honeypotConflict } from '../src/features/honeypot/channel.js';
import { rolePanelCard } from '../src/features/role-panels/cards.js';
import { rolePanelChannelCleanup } from '../src/features/role-panels/cleanup.js';
import { rolePanelLimits } from '../src/features/role-panels/config.js';
import { rolePanelDetailText, rolePanelListText } from '../src/features/role-panels/list-text.js';
import { rolePanelCards, rolePanelKey } from '../src/features/role-panels/panel.js';
import {
  addRolePanelRole,
  createRolePanel,
  getRolePanel,
  getRolePanelRole,
  rolePanelList,
  rolePanelRoleList,
} from '../src/features/role-panels/store.js';
import { addAlwaysRole } from '../src/features/roles/store.js';
import { addAutoRole, setJackpotRole, setLogChannel } from '../src/features/settings/store.js';
import { ticketTranscriptConflict } from '../src/features/tickets/checks.js';
import { ticketStaffRoleProblem } from '../src/features/tickets/command-kit.js';
import { cardButtons, cardText } from './support/card.js';
import { testDatabase } from './support/db.js';
import { testEnv } from './support/env.js';
import { makeButton } from './support/interaction.js';
import {
  postedRolePanel,
  type RolePanelWorld,
  resetRolePanels,
  roleIds,
  rolePanelCommand,
  rolePanelWorld,
} from './support/role-panels.js';
import { boughtRole, sellRole } from './support/shop-roles.js';
import { answer, configLog, discordError, ids, interact, seedPanel } from './support/tickets.js';

const { red, blue, green, senior } = roleIds;

let client: ReturnType<typeof createClient>;
let db: Db;
let world: RolePanelWorld;

beforeAll(async () => {
  client = createClient(testEnv);
  await client.stores.load();
});

beforeEach(() => {
  db = testDatabase();
  resetRolePanels(db);
  world = rolePanelWorld(client);
});

/** Runs `/rolepanels <path>` and returns its answer's text. */
async function run(path: string, options: Record<string, unknown> = {}, userId?: string) {
  const interaction = await interact(
    client,
    rolePanelCommand(client, world, path, options, userId),
  );
  return cardText(answer(interaction));
}

const offer = (panel: number, roleId: string, options: Record<string, unknown> = {}) =>
  run('role add', { panel, role: { id: roleId }, ...options });

const quarantine = (userId: string) =>
  db.insert(antinukeQuarantines).values({ guildId: ids.guild, userId, createdAt: 1 }).run();

describe('/rolepanels panel create', () => {
  it('posts a panel and logs it', async () => {
    const log = configLog(client, db);
    const text = await run('panel create', {
      channel: world.panelChannel,
      title: 'Pick *one*',
      mode: 'one',
    });
    expect(text).toContain('Posted the role panel **Pick \\*one\\***');
    const [panel] = rolePanelList(db, ids.guild);
    expect(panel).toMatchObject({ mode: 'one', style: 'buttons', channelId: ids.panelChannel });
    expect(panel?.messageId).toBe(world.panelChannel.history[0]?.id);
    await vi.waitFor(() => expect(log.text()).toContain('Role panel created'));
  });

  it('keeps nothing when the panel cannot be posted', async () => {
    world.panelChannel.send.mockRejectedValueOnce(discordError(RESTJSONErrorCodes.MissingAccess));
    const text = await run('panel create', { channel: world.panelChannel, title: 'Colours' });
    expect(text).toContain("I couldn't post the panel");
    expect(rolePanelList(db, ids.guild)).toEqual([]);
  });

  it('refuses a channel another feature uses, and one it cannot post in', async () => {
    setLogChannel(db, ids.guild, 'mod', ids.panelChannel, 1);
    expect(await run('panel create', { channel: world.panelChannel, title: 'A' })).toContain(
      'is a log channel',
    );
    const closed = world.textChannel(ids.otherChannel, { permissions: { me: 0n } });
    expect(await run('panel create', { channel: closed, title: 'A' })).toContain('I need');
    expect(rolePanelList(db, ids.guild)).toEqual([]);
  });

  it('stops at the most panels a server can have', async () => {
    for (let i = 0; i < rolePanelLimits.maxPanels; i++) await postedRolePanel(db, { roles: [] });
    expect(await run('panel create', { channel: world.panelChannel, title: 'More' })).toContain(
      `already has ${rolePanelLimits.maxPanels} role panels`,
    );
  });
});

describe('who may change role panels', () => {
  it('needs both permissions on the server, not only in the channel', async () => {
    const { panelId } = await postedRolePanel(db, { roles: [] });
    for (const permissions of [PermissionFlagsBits.ManageGuild, PermissionFlagsBits.ManageRoles]) {
      const member = world.join(ids.staff, { permissions });
      member.roles.highest.position = 8;
      expect(
        await run('role add', { panel: panelId, role: { id: red } }, ids.staff),
        String(permissions),
      ).toMatch(/You need the Manage/);
    }
    expect(rolePanelRoleList(db, ids.guild, panelId)).toEqual([]);
  });

  it('refuses a role at or above their own, except for the owner', async () => {
    const { panelId } = await postedRolePanel(db, { roles: [] });
    expect(await offer(panelId, senior)).toContain('at or above your highest role');
    expect(getRolePanelRole(db, ids.guild, senior)).toBeUndefined();
    world.guild.ownerId = ids.admin;
    expect(await offer(panelId, senior)).toContain('Members can now give themselves');
  });

  it('refuses to move a panel that offers a role above theirs', async () => {
    const { panelId } = await postedRolePanel(db, { roles: [red, senior] });
    const desk = world.textChannel(ids.otherChannel);
    expect(await run('panel edit', { panel: panelId, channel: desk })).toContain(
      'at or above your highest role',
    );
    expect(desk.send).not.toHaveBeenCalled();
  });

  it('refuses a quarantined staff member every change, and lets them look', async () => {
    const { panelId } = await postedRolePanel(db);
    quarantine(ids.admin);
    for (const [path, options] of [
      ['panel create', { channel: world.panelChannel, title: 'A' }],
      ['panel edit', { panel: panelId, title: 'A' }],
      ['panel delete', { panel: panelId }],
      ['role add', { panel: panelId, role: { id: green } }],
      ['role edit', { role: red, label: 'A' }],
      ['role remove', { role: red }],
    ] as const) {
      expect(await run(path, options), path).toContain('quarantined');
    }
    expect(rolePanelRoleList(db, ids.guild, panelId)).toHaveLength(2);
    expect(await run('panel list')).toContain('Colours');
  });
});

describe('/rolepanels role add', () => {
  it('shows the role on the card under its own name by default', async () => {
    const { panelId, messageId } = await postedRolePanel(db, { roles: [] });
    await offer(panelId, red);
    expect(getRolePanelRole(db, ids.guild, red)?.label).toBe(world.roles.get(red)?.name);
    const [edited, payload] = world.panelChannel.messages.edit.mock.calls[0] ?? [];
    expect(edited).toBe(messageId);
    expect(cardButtons(payload)).toEqual([`rp:b:${ids.guild}:${panelId}:${red}`]);
  });

  it.each<[string, () => void, string]>([
    ['with moderator permissions', () => world.grant(red, PermissionFlagsBits.KickMembers), 'mod'],
    [
      'with a moderator permission in a channel',
      () => world.overwrite(red, PermissionFlagsBits.ManageThreads),
      'Channel overwrites give',
    ],
    [
      'of an integration',
      () => Object.assign(world.roles.get(red) ?? {}, { managed: true }),
      'managed by an integration',
    ],
    [
      'above the bot',
      () => Object.assign(world.roles.get(red) ?? {}, { position: 10 }),
      'at or above my highest role',
    ],
    [
      'of the join gate',
      () =>
        setJoinGate(db, ids.guild, { channelId: ids.otherChannel, roleId: red, messageId: 'm' }, 1),
      "join gate's verification role",
    ],
    ['that is an always-role', () => addAlwaysRole(db, ids.guild, red, 1), 'an always-role'],
    ['that is an auto-role', () => addAutoRole(db, ids.guild, red, 'member', 1), 'an auto-role'],
    ['that is the jackpot role', () => setJackpotRole(db, ids.guild, red, 1), 'jackpot role'],
    ['that staffs tickets', () => seedPanel(db, { staffRoleId: red }), 'a ticket staff role'],
    [
      'that manages giveaways',
      () => setGiveawaySettings(db, ids.guild, { managerRoleId: red }, 1),
      'the giveaway manager role',
    ],
    ['the shop sells', () => sellRole(db, red), 'is sold in the role shop'],
    ['the shop still has to take back', () => boughtRole(db, red, ids.admin), 'for a limited time'],
  ])('refuses a role %s', async (_name, arrange, why) => {
    const { panelId } = await postedRolePanel(db, { roles: [] });
    arrange();
    expect(await offer(panelId, red)).toContain(why);
    expect(rolePanelRoleList(db, ids.guild, panelId)).toEqual([]);
  });

  it('refuses @everyone', async () => {
    const { panelId } = await postedRolePanel(db, { roles: [] });
    expect(await offer(panelId, ids.guild)).toContain("`@everyone` can't be on a role panel");
  });

  it('keeps a role on one panel, so no panel gets around an "only one" panel', async () => {
    await postedRolePanel(db, { mode: 'one', roles: [red], title: 'Teams' });
    const other = await postedRolePanel(db, { roles: [] });
    expect(await offer(other.panelId, red)).toContain('already on the role panel **Teams**');
    expect(rolePanelRoleList(db, ids.guild, other.panelId)).toEqual([]);
  });

  it('refuses an emoji Discord would refuse the whole card for', async () => {
    const { panelId } = await postedRolePanel(db, { roles: [] });
    expect(await offer(panelId, red, { emoji: '<:gone:123456789012345678>' })).toContain(
      'Give one emoji',
    );
    expect(await offer(panelId, red, { emoji: '🎨' })).toContain('Members can now');
    expect(getRolePanelRole(db, ids.guild, red)?.emoji).toBe('🎨');
  });

  it('stops at 25 roles', async () => {
    const { panelId } = await postedRolePanel(db, { roles: fullPanel() });
    expect(await offer(panelId, green)).toContain('already has 25 roles');
  });
});

const fullPanel = () => Array.from({ length: 25 }, (_, i) => `42000000000000${1000 + i}`);

describe('other features refuse a role members give themselves', () => {
  it('as the verification role and as ticket staff', async () => {
    await postedRolePanel(db, { roles: [red] });
    const facts = { id: red, guildId: ids.guild, position: 2, managed: false, permissions: 0n };
    const bot = { highest: 10, canManageRoles: true };
    const owner = { highest: 20, isOwner: true };
    expect(gateRoleProblem(db, facts, bot, owner)).toContain('is on a role panel');
    expect(gateRoleProblem(db, { ...facts, id: green }, bot, owner)).toBeUndefined();
    const role = { id: red, managed: false };
    expect(ticketStaffRoleProblem(db, world.asGuild, role)).toContain('is on a role panel');
  });

  it.each([
    ['autorole add', 'settings', 'an auto-role'],
    ['jackpot set', 'settings', 'the jackpot role'],
    ['alwaysrole add', 'settings', 'an always-role'],
    ['giveaways set', 'settings', 'the giveaway manager role'],
  ])('with /settings %s', async (path, commandName, as) => {
    await postedRolePanel(db, { roles: [red] });
    const interaction = {
      ...rolePanelCommand(client, world, path, {
        role: world.roles.get(red),
        'manager-role': world.roles.get(red),
      }),
      commandName,
    };
    Object.assign(interaction, { member: world.members.get(ids.admin) });
    await interact(client, interaction);
    expect(cardText(answer(interaction))).toContain(`so it can't be ${as}`);
  });
});

describe('other features refuse a role panel channel', () => {
  it('for logs, the honeypot, the join gate, the Hall of Fame, appeals and transcripts', async () => {
    await postedRolePanel(db);
    const id = ids.panelChannel;
    const taken = 'holds a role panel';
    expect(honeypotConflict(db, ids.guild, id)).toContain(taken);
    expect(gateChannelConflict(db, ids.guild, id)).toContain(taken);
    expect(ticketTranscriptConflict(db, ids.guild, id)).toContain(taken);
    Object.assign(world.guild, { fetch: async () => world.guild });
    Object.assign(world.panelChannel, { guildId: ids.guild });
    for (const [path, options] of [
      ['logs set', { type: 'mod', channel: world.panelChannel }],
      ['halloffame set', { channel: world.panelChannel }],
      ['appeals set', { channel: world.panelChannel }],
    ] as const) {
      const interaction = {
        ...rolePanelCommand(client, world, path, options),
        commandName: 'settings',
        member: world.members.get(ids.admin),
      };
      await interact(client, interaction);
      expect(cardText(answer(interaction)), path).toContain(taken);
    }
    expect(world.panelChannel.send).toHaveBeenCalledOnce();
  });
});

describe('/rolepanels role edit and remove', () => {
  it('changes the label and clears the emoji', async () => {
    const { panelId } = await postedRolePanel(db, { roles: [] });
    await offer(panelId, red, { emoji: '🎨' });
    expect(await run('role edit', { role: red, label: 'Crimson', clear: 'emoji' })).toContain(
      'Updated',
    );
    expect(getRolePanelRole(db, ids.guild, red)).toMatchObject({ label: 'Crimson', emoji: null });
  });

  it('takes a role off the card, also one above the caller, and logs it', async () => {
    const log = configLog(client, db);
    const { panelId } = await postedRolePanel(db, { roles: [senior, blue] });
    expect(await run('role remove', { role: senior })).toContain('Members who have it keep it');
    expect(cardButtons(world.panelChannel.messages.edit.mock.calls.at(-1)?.[1])).toEqual([
      `rp:b:${ids.guild}:${panelId}:${blue}`,
    ]);
    await vi.waitFor(() => expect(log.text()).toContain('Role panel role removed'));
    expect(await run('role remove', { role: 'nonsense' })).toContain("isn't on a panel");
  });
});

describe('/rolepanels panel edit', () => {
  it('moves the panel: posted there first, then the old card goes', async () => {
    const posted = await postedRolePanel(db);
    const desk = world.textChannel(ids.otherChannel);
    expect(await run('panel edit', { panel: posted.panelId, channel: desk })).toContain('Moved');
    expect(getRolePanel(db, ids.guild, posted.panelId)).toMatchObject({
      channelId: ids.otherChannel,
      messageId: desk.history[0]?.id,
    });
    await vi.waitFor(() =>
      expect(world.panelChannel.messages.delete).toHaveBeenCalledWith(posted.messageId),
    );
  });

  it('leaves the panel as it was when it cannot be posted in the new channel', async () => {
    const posted = await postedRolePanel(db);
    const desk = world.textChannel(ids.otherChannel);
    desk.send.mockRejectedValueOnce(discordError(RESTJSONErrorCodes.MissingAccess));
    const text = await run('panel edit', {
      panel: posted.panelId,
      channel: desk,
      title: 'New',
      mode: 'one',
    });
    expect(text).toContain('unchanged');
    expect(getRolePanel(db, ids.guild, posted.panelId)).toMatchObject({
      channelId: ids.panelChannel,
      messageId: posted.messageId,
      title: 'Colours',
      mode: 'any',
    });
    expect(world.panelChannel.messages.delete).not.toHaveBeenCalled();
  });
});

describe('/rolepanels panel delete', () => {
  async function prompt(panelId: number) {
    const interaction = await interact(
      client,
      rolePanelCommand(client, world, 'panel delete', { panel: panelId }),
    );
    const [confirm = ''] = cardButtons(answer(interaction));
    return confirm;
  }

  const confirm = async (customId: string) => {
    const button = {
      ...makeButton(client, { customId, userId: ids.admin, guildId: ids.guild }),
      guild: world.guild,
      deferUpdate: vi.fn(async () => undefined),
    };
    client.emit(Events.InteractionCreate, button as never);
    await vi.waitFor(() => expect(button.editReply).toHaveBeenCalled());
    return cardText(button.editReply.mock.calls[0]?.[0]);
  };

  it('deletes nothing until it is confirmed, then the panel, its list and its card', async () => {
    const { panelId, messageId } = await postedRolePanel(db);
    const customId = await prompt(panelId);
    expect(getRolePanel(db, ids.guild, panelId)).toBeDefined();
    expect(await confirm(customId)).toContain('Deleted the role panel **Colours**');
    expect(getRolePanel(db, ids.guild, panelId)).toBeUndefined();
    expect(getRolePanelRole(db, ids.guild, red)).toBeUndefined();
    await vi.waitFor(() =>
      expect(world.panelChannel.messages.delete).toHaveBeenCalledWith(messageId),
    );
  });

  it('checks the staff member again when they confirm', async () => {
    const { panelId } = await postedRolePanel(db);
    const customId = await prompt(panelId);
    quarantine(ids.admin);
    expect(await confirm(customId)).toContain('quarantined');
    expect(getRolePanel(db, ids.guild, panelId)).toBeDefined();

    db.delete(antinukeQuarantines).run();
    const again = await prompt(panelId);
    world.join(ids.admin, { permissions: PermissionFlagsBits.ManageRoles });
    expect(await confirm(again)).toContain('You need the Manage Server');
    expect(getRolePanel(db, ids.guild, panelId)).toBeDefined();
  });
});

describe('keeping panels posted and tidy', () => {
  const forget = (messageId: string) =>
    world.panelChannel.messages.edit.mockImplementation(async (id: string) => {
      if (id === messageId) throw discordError(RESTJSONErrorCodes.UnknownMessage, 404);
      return { id };
    });

  it('posts a deleted card again, also after a purge', async () => {
    const { panelId, messageId } = await postedRolePanel(db);
    forget(messageId);
    client.emit(Events.MessageDelete, {
      id: messageId,
      guildId: ids.guild,
      channelId: ids.panelChannel,
      partial: true,
    } as never);
    await vi.waitFor(() =>
      expect(getRolePanel(db, ids.guild, panelId)?.messageId).not.toBe(messageId),
    );
    const second = getRolePanel(db, ids.guild, panelId)?.messageId ?? '';
    forget(second);
    client.emit(
      Events.MessageBulkDelete,
      new Map([[second, { id: second }]]) as never,
      { id: ids.panelChannel, guildId: ids.guild } as never,
    );
    await vi.waitFor(() =>
      expect(getRolePanel(db, ids.guild, panelId)?.messageId).not.toBe(second),
    );
    expect(world.panelChannel.send).toHaveBeenCalledTimes(3);
  });

  it('posts at startup what went missing while the bot was off', async () => {
    const deleted = await postedRolePanel(db, { roles: [red] });
    forget(deleted.messageId);
    // Cut off between saving the panel and posting it.
    const unposted = createRolePanel(
      db,
      ids.guild,
      { channelId: ids.panelChannel, title: 'B', description: '', style: 'menu', mode: 'any' },
      1,
    );
    if (unposted === 'full') throw new Error('panel limit');
    const kept = await postedRolePanel(db, { roles: [blue] });
    client.guilds.cache.set(ids.guild, world.asGuild);
    try {
      await rolePanelCards.ensureAll(0);
    } finally {
      client.guilds.cache.delete(ids.guild);
    }
    const messageOf = (panelId: number) => getRolePanel(db, ids.guild, panelId)?.messageId;
    const sent = world.panelChannel.history.map(({ id }) => id);
    expect(messageOf(deleted.panelId)).not.toBe(deleted.messageId);
    expect(sent).toContain(messageOf(deleted.panelId));
    expect(sent).toContain(messageOf(unposted.id));
    expect(messageOf(kept.panelId)).toBe(kept.messageId);
    expect(world.panelChannel.send).toHaveBeenCalledTimes(4);
  });

  it('takes a deleted role off its panel, redraws the card and says so', async () => {
    const log = configLog(client, db);
    const { panelId, messageId } = await postedRolePanel(db);
    const role = world.roles.get(red);
    world.roles.delete(red);
    client.emit(Events.GuildRoleDelete, role as never);
    await vi.waitFor(() => expect(getRolePanelRole(db, ids.guild, red)).toBeUndefined());
    await vi.waitFor(() => expect(log.text()).toContain('is off the role panel **Colours**'));
    await vi.waitFor(
      () =>
        expect(world.panelChannel.messages.edit).toHaveBeenCalledWith(messageId, expect.anything()),
      { timeout: 5_000 },
    );
    expect(cardButtons(world.panelChannel.messages.edit.mock.calls.at(-1)?.[1])).toEqual([
      `rp:b:${ids.guild}:${panelId}:${blue}`,
    ]);
  });

  it('deletes the panels of a deleted channel with their roles, and no others', async () => {
    await postedRolePanel(db, { roles: [red] });
    world.textChannel(ids.otherChannel);
    const kept = await postedRolePanel(db, { channelId: ids.otherChannel, roles: [blue] });
    const notices = db.transaction((tx) =>
      rolePanelChannelCleanup.run(
        tx,
        { id: ids.panelChannel, guildId: ids.guild, hasThreads: true },
        2,
      ),
    );
    expect(notices).toHaveLength(1);
    expect(rolePanelList(db, ids.guild).map(({ id }) => id)).toEqual([kept.panelId]);
    expect(getRolePanelRole(db, ids.guild, red)).toBeUndefined();
    expect(getRolePanelRole(db, ids.guild, blue)).toBeDefined();
  });

  it('shows a role without a custom emoji that was deleted, so the card can still post', async () => {
    const { panelId } = await postedRolePanel(db, { roles: [] });
    addRolePanelRole(db, {
      guildId: ids.guild,
      panelId,
      roleId: red,
      label: 'Red',
      emoji: '<:gone:123456789012345678>',
    });
    expect(await rolePanelCards.ensure(rolePanelKey(ids.guild, panelId))).toBe('edited');
    const payload = world.panelChannel.messages.edit.mock.calls.at(-1)?.[1];
    expect(JSON.stringify(payload?.components)).not.toContain('gone');
  });
});

describe('the largest panels', () => {
  const longest = '*'.repeat(rolePanelLimits.labelMax);
  const roles = fullPanel().map((roleId, position) => ({
    guildId: ids.guild,
    panelId: 999_999_999,
    roleId,
    position,
    label: longest,
    emoji: '<a:abcdefghijklmnopqrstuvwxyzabcdef:12345678901234567890>',
  }));

  it.each(['buttons', 'menu'] as const)('fit in one message with %s', (style) => {
    const json = rolePanelCard(
      {
        guildId: ids.guild,
        id: 999_999_999,
        title: '*'.repeat(rolePanelLimits.titleMax),
        description: '_'.repeat(rolePanelLimits.descriptionMax),
        style,
        mode: 'one',
      },
      roles,
    ).toJSON();
    let components = 0;
    let offered = 0;
    const walk = (component: { type: number; components?: unknown[]; options?: unknown[] }) => {
      components++;
      if (component.type === ComponentType.Button) offered++;
      offered += component.options?.length ?? 0;
      for (const child of component.components ?? []) walk(child as never);
    };
    walk(json as never);
    expect(components).toBeLessThanOrEqual(40);
    expect(offered).toBe(25);
    const text = cardText({ components: [json] });
    expect(text.length).toBeLessThan(4_000);
    // Nothing was cut: the hint after the text is still there.
    expect(text).toContain('You can have one of these.');
  });

  it.each(['buttons', 'menu'] as const)('post with labels full of emoji on %s', async (style) => {
    const { panelId } = await postedRolePanel(db, { roles: [], style });
    // Discord takes 80 of them in the option; a button holds 80 UTF-16 units, so half.
    expect(await offer(panelId, red, { label: '😀'.repeat(80) })).toBe(
      `Members can now give themselves <@&${red}> on **Colours** in <#${ids.panelChannel}>.`,
    );
    const shown = JSON.stringify(world.panelChannel.messages.edit.mock.calls.at(-1)?.[1]);
    expect(shown).toContain(`"${'😀'.repeat(39)}…"`);
  });

  it('keep the list and one panel in full within a message', () => {
    for (let panel = 0; panel < rolePanelLimits.maxPanels; panel++) {
      const created = createRolePanel(
        db,
        ids.guild,
        {
          channelId: ids.panelChannel,
          title: '*'.repeat(rolePanelLimits.titleMax),
          description: '',
          style: 'buttons',
          mode: 'one',
        },
        1,
      );
      if (created === 'full') throw new Error('panel limit');
      for (const role of roles) {
        addRolePanelRole(db, {
          ...role,
          panelId: created.id,
          roleId: `${43 + panel}${role.roleId.slice(2)}`,
        });
      }
    }
    expect(rolePanelListText(db, world.asGuild).length).toBeLessThanOrEqual(4_000);
    const [first] = rolePanelList(db, ids.guild);
    if (!first) throw new Error('no panel');
    const detail = rolePanelDetailText(db, world.asGuild, first);
    expect(detail.length).toBeLessThanOrEqual(4_000);
    for (const { roleId } of rolePanelRoleList(db, ids.guild, first.id)) {
      expect(detail).toContain(`<@&${roleId}>`);
    }
  });
});
