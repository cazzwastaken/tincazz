import { container } from '@sapphire/framework';
import {
  ApplicationIntegrationType,
  ChannelType,
  ComponentType,
  type ContainerBuilder,
  Events,
  InteractionContextType,
  InteractionType,
  MessageFlags,
  MessageFlagsBitField,
  PermissionFlagsBits,
  PermissionsBitField,
  SlashCommandBuilder,
} from 'discord.js';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import { closeDatabase } from '../src/db/index.js';
import { guildSettings } from '../src/db/schema.js';
import { beginQuarantine } from '../src/features/antinuke/store.js';
import { setGateAge, setJoinGate } from '../src/features/gate/store.js';
import { setHoneypot } from '../src/features/honeypot/index.js';
import { botPermissionBits, inviteUrl } from '../src/features/install/index.js';
import {
  addAutoRole,
  logChannelId,
  messageLogsMode,
  setLogChannel,
} from '../src/features/settings/store.js';
import {
  decodeSetupId,
  quickPresets,
  type SetupAction,
  setupControls,
  welcomeControls,
} from '../src/features/setup/index.js';
import { testDatabase } from './support/db.js';
import { testEnv } from './support/env.js';
import { makeButton, makeChatInput, makeMe } from './support/interaction.js';

let client: ReturnType<typeof createClient>;
const guildId = '2';
const actorId = '9';
const appId = '1234';
const manage = PermissionFlagsBits.ManageGuild;

function fakeChannel(
  id: string,
  type: ChannelType = ChannelType.GuildText,
  bits = PermissionsBitField.All,
) {
  const editConfirmation = vi.fn(async (_options: unknown) => undefined);
  return {
    id,
    guildId,
    type,
    flags: { any: () => false },
    isSendable: () => true,
    permissionsFor: vi.fn(() => new PermissionsBitField(bits)),
    editConfirmation,
    send: vi.fn(async (_options: unknown) => ({ id: '11', edit: editConfirmation })),
    messages: { delete: vi.fn(async (_id: string) => undefined) },
  };
}

function fakeGuild(
  channels: ReturnType<typeof fakeChannel>[] = [],
  bits = PermissionsBitField.All,
) {
  const actorPermissions = new PermissionsBitField(manage);
  return {
    id: guildId,
    available: true,
    ownerId: '123',
    client: { application: { id: appId } },
    actorPermissions,
    fetch: vi.fn(async () => undefined),
    channels: { cache: new Map(channels.map((channel) => [channel.id, channel])) },
    roles: { cache: new Map() },
    members: {
      me: { ...makeMe(), permissions: new PermissionsBitField(bits) },
      cache: new Map(),
      fetch: vi.fn(async (_options: { user: string; force: boolean }) => ({
        permissions: actorPermissions,
      })),
    },
  };
}

type TestGuild = ReturnType<typeof fakeGuild>;
interface Reply {
  flags: number;
  components: [ContainerBuilder];
}

beforeAll(async () => {
  client = createClient(testEnv);
  await client.stores.load();
});

beforeEach(() => {
  container.db = testDatabase();
  container.logger = { warn: vi.fn(), info: vi.fn(), error: vi.fn() } as never;
});

afterEach(() => {
  client.channels.cache.clear();
  closeDatabase(container.db);
});

async function openQuick(guild: TestGuild, permissions: bigint = manage) {
  const interaction = makeChatInput(client, {
    commandName: 'setup',
    userId: actorId,
    guild,
    permissions,
  });
  client.emit(Events.InteractionCreate, interaction as never);
  await vi.waitFor(() => expect(interaction.reply).toHaveBeenCalledOnce());
  return { card: (interaction.reply.mock.calls as unknown as [[Reply]])[0][0] };
}

/** Opens `/setup` and moves on to its logs page; a refusal has nowhere to go. */
async function open(guild: TestGuild, permissions: bigint = manage) {
  const { card } = await openQuick(guild, permissions);
  if (controls(card).length === 0) return { card };
  return { card: (await press(guild, customId(card, 'page', 'logs'))).card };
}

function controls(card: Reply) {
  return card.components[0]
    .toJSON()
    .components.flatMap((component) =>
      component.type === ComponentType.ActionRow
        ? component.components.flatMap((control) =>
            'custom_id' in control ? [control.custom_id] : [],
          )
        : [],
    );
}

function customId(card: Reply, kind: SetupAction['kind'], page?: string) {
  const id = controls(card).find((id) => {
    const action = decodeSetupId(id)?.action;
    return (
      action?.kind === kind &&
      (page === undefined || (action.kind === 'page' && action.page === page))
    );
  });
  if (!id) throw new Error(`Missing ${kind} control (${page})`);
  return id;
}

interface PressOptions {
  who?: string;
  permissions?: bigint;
  ephemeral?: boolean;
  originalId?: string;
  authorId?: string;
  guild?: TestGuild | null;
  duringDefer?: () => void;
  /** Opened from the welcome instead of `/setup`. */
  fromWelcome?: boolean;
}

async function press(
  world: TestGuild,
  id: string,
  values: string[] = [],
  options: PressOptions = {},
) {
  const action = decodeSetupId(id)?.action.kind;
  const control = action && setupControls[action];
  const button = control === 'button';
  const base = makeButton(client, {
    customId: id,
    userId: options.who ?? actorId,
    messageId: '88',
  });
  const deferUpdate = vi.fn(async () => {
    options.duringDefer?.();
  });
  const interaction = {
    ...base,
    applicationId: appId,
    guild: options.guild === undefined ? world : options.guild,
    memberPermissions: new PermissionsBitField(options.permissions ?? manage),
    isMessageComponent: () => true,
    isButton: () => button,
    isStringSelectMenu: () => control === 'string',
    isChannelSelectMenu: () => control === 'channel',
    isRoleSelectMenu: () => false,
    isAnySelectMenu: () => !button,
    values,
    deferUpdate,
    message: {
      ...base.message,
      author: { id: options.authorId ?? appId },
      channelId: base.channelId,
      flags: new MessageFlagsBitField(options.ephemeral === false ? 0 : MessageFlags.Ephemeral),
      interactionMetadata: {
        type: options.fromWelcome
          ? InteractionType.MessageComponent
          : InteractionType.ApplicationCommand,
        id: options.originalId ?? '42',
        user: { id: actorId },
        originalResponseMessageId: null,
      },
    },
  };
  const handler = client.stores.get('interaction-handlers').get('setup-components');
  if (!handler) throw new Error('Missing setup component handler');
  const parsed = await handler.parse(interaction as never);
  if (parsed.isSome()) await handler.run(interaction as never, parsed.unwrap() as never);
  return {
    card: base.editReply.mock.calls[0]?.[0] as Reply,
    reply: base.reply.mock.calls[0]?.[0] as Reply | undefined,
    deferUpdate,
  };
}

async function selectChannel(guild: TestGuild, card: Reply, channel: string, route?: string) {
  const logs = route ? (await press(guild, customId(card, 'route'), [route])).card : card;
  return (await press(guild, customId(logs, 'channel'), [channel])).card;
}

const rows = () => container.db.select().from(guildSettings).all();
const destinations = () =>
  (['mod', 'config', 'economy'] as const).map((kind) => logChannelId(container.db, guildId, kind));

describe('/setup', () => {
  it('registers a Manage Server slash command only for guild installs and contexts', () => {
    const builder = new SlashCommandBuilder();
    const command = client.stores.get('commands').get('setup');
    const registry = {
      registerChatInputCommand: (build: (b: SlashCommandBuilder) => unknown) => build(builder),
    };
    command?.registerApplicationCommands?.(registry as never);
    expect(builder.toJSON()).toMatchObject({
      name: 'setup',
      integration_types: [ApplicationIntegrationType.GuildInstall],
      contexts: [InteractionContextType.Guild],
      default_member_permissions: manage.toString(),
    });
  });

  it('opens privately, and selection, navigation, finishing and reopening are read-only', async () => {
    const channel = fakeChannel('50');
    const guild = fakeGuild([channel]);
    expect((await openQuick(guild)).card.flags & MessageFlags.Ephemeral).toBeTruthy();
    const { card } = await open(guild);
    expect(JSON.stringify(card)).toContain('Setup · 1. Logs');
    expect(JSON.stringify(card)).toContain('I have every permission Tincazz uses');
    const selected = await selectChannel(guild, card, '50');
    expect(JSON.stringify(selected)).toContain('Set all logs to this channel');
    expect(rows()).toEqual([]);
    const next = await press(guild, customId(selected, 'page', 'messages'));
    expect(next.deferUpdate).toHaveBeenCalledOnce();
    expect(JSON.stringify(next.card)).toContain('**Current mode:** off');
    const finished = await press(guild, customId(next.card, 'page', 'done'));
    const summary = JSON.stringify(finished.card);
    expect(summary).toContain('Setup complete');
    expect(summary).toContain('🟢 **Moderation DMs:** on, with the reason');
    expect(summary).toContain('**Not set up yet:** Logs, Message logging');
    expect(summary).not.toContain('Needs attention');
    expect(controls(finished.card)).toEqual([]);
    expect(JSON.stringify((await open(guild)).card)).toContain('**Mod log:** not set');
    expect(rows()).toEqual([]);
    expect(channel.send).not.toHaveBeenCalled();
  });

  it('refuses a staff member anti-nuke quarantined, on open and on a press', async () => {
    const channel = fakeChannel('50');
    const guild = fakeGuild([channel]);
    const selected = await selectChannel(guild, (await open(guild)).card, '50');
    beginQuarantine(container.db, { guildId, userId: actorId, roleIds: [], now: 1 });
    const denied = await open(guild);
    expect(JSON.stringify(denied.card)).toContain('Anti-nuke quarantined you');
    const pressDenied = await press(guild, customId(selected, 'apply'), []);
    expect(JSON.stringify(pressDenied.reply)).toContain('Anti-nuke quarantined you');
    expect(rows()).toEqual([]);
    expect(channel.send).not.toHaveBeenCalled();
  });

  it('refuses without Manage Server both on open and after a private card has been shown', async () => {
    const channel = fakeChannel('50');
    const guild = fakeGuild([channel]);
    const denied = await open(guild, 0n);
    expect(JSON.stringify(denied.card)).toContain('Manage Server');
    expect(controls(denied.card)).toEqual([]);
    const selected = await selectChannel(guild, (await open(guild)).card, '50');
    const pressDenied = await press(guild, customId(selected, 'apply'), [], { permissions: 0n });
    expect(JSON.stringify(pressDenied.reply)).toContain('Manage Server');
    expect(pressDenied.reply?.flags).toBe(MessageFlags.Ephemeral | MessageFlags.IsComponentsV2);
    expect(pressDenied.deferUpdate).not.toHaveBeenCalled();
    expect(rows()).toEqual([]);
    expect(channel.send).not.toHaveBeenCalled();
  });

  it.each(['apply', 'mode'] as const)(
    'rechecks the current actor for %s after deferring',
    async (kind) => {
      const channel = fakeChannel('50');
      const guild = fakeGuild([channel]);
      const { card } = await open(guild);
      const step =
        kind === 'apply'
          ? await selectChannel(guild, card, channel.id)
          : (await press(guild, customId(card, 'page', 'messages'))).card;
      expect(guild.members.fetch).not.toHaveBeenCalled();
      const denied = await press(guild, customId(step, kind), kind === 'mode' ? ['content'] : [], {
        duringDefer: () => {
          guild.actorPermissions.remove(manage);
        },
      });
      expect(guild.members.fetch).toHaveBeenCalledExactlyOnceWith({ user: actorId, force: true });
      expect(guild.fetch).toHaveBeenCalledOnce();
      expect(JSON.stringify(denied.card)).toContain('Manage Server');
      expect(controls(denied.card)).toEqual([]);
      expect(rows()).toEqual([]);
      expect(channel.send).not.toHaveBeenCalled();
    },
  );

  it('fails closed when the server role and owner refresh fails', async () => {
    const guild = fakeGuild();
    const { card } = await open(guild);
    const messages = (await press(guild, customId(card, 'page', 'messages'))).card;
    guild.fetch.mockRejectedValueOnce(new Error('Discord failed'));
    const denied = await press(guild, customId(messages, 'mode'), ['content']);
    expect(JSON.stringify(denied.card)).toContain("couldn't check your server permissions");
    expect(rows()).toEqual([]);
  });

  it('does not commit a route after permission is lost during the provisional send', async () => {
    const channel = fakeChannel('50');
    const guild = fakeGuild([channel]);
    client.channels.cache.set(channel.id, channel as never);
    const step = await selectChannel(guild, (await open(guild)).card, channel.id);
    channel.send.mockImplementationOnce(async () => {
      guild.actorPermissions.remove(manage);
      return { id: '11', edit: channel.editConfirmation };
    });
    const denied = await press(guild, customId(step, 'apply'));
    expect(JSON.stringify(denied.card)).toContain('Manage Server');
    expect(guild.members.fetch).toHaveBeenCalledTimes(2);
    expect(destinations()).toEqual([undefined, undefined, undefined]);
    expect(channel.messages.delete).toHaveBeenCalledExactlyOnceWith('11');
    expect(channel.editConfirmation).not.toHaveBeenCalled();
  });

  it('leaves only a neutral notice if channel permission loss prevents commit and cleanup', async () => {
    const channel = fakeChannel('50');
    const guild = fakeGuild([channel]);
    client.channels.cache.set(channel.id, channel as never);
    const step = await selectChannel(guild, (await open(guild)).card, channel.id);
    channel.send.mockImplementationOnce(async () => {
      channel.permissionsFor.mockReturnValue(new PermissionsBitField(0n));
      return { id: '11', edit: channel.editConfirmation };
    });
    channel.messages.delete.mockRejectedValueOnce(new Error('Missing Access'));
    const denied = await press(guild, customId(step, 'apply'));
    expect(JSON.stringify(denied.card)).toContain('I need View Channel and Send Messages');
    expect(JSON.stringify(channel.send.mock.calls)).toContain('Settings have not changed yet.');
    expect(channel.messages.delete).toHaveBeenCalledExactlyOnceWith('11');
    expect(channel.editConfirmation).not.toHaveBeenCalled();
    expect(rows()).toEqual([]);
  });

  it('requires the original private card, its actor, and a loaded server', async () => {
    const channel = fakeChannel('50');
    const guild = fakeGuild([channel]);
    const selected = await selectChannel(guild, (await open(guild)).card, '50');
    const apply = customId(selected, 'apply');
    for (const options of [
      { who: '8' },
      { originalId: '41' },
      { ephemeral: false },
      { authorId: '99' },
    ]) {
      const denied = await press(guild, apply, [], options);
      expect(JSON.stringify(denied.reply)).toContain('not your original setup card');
      expect(denied.deferUpdate).not.toHaveBeenCalled();
    }
    expect(JSON.stringify((await press(guild, apply, [], { guild: null })).reply)).toContain(
      'needs Tincazz in this server',
    );
    expect(
      JSON.stringify(
        (await press(guild, apply, [], { guild: { ...guild, available: false } })).reply,
      ),
    ).toContain('where Tincazz is available');
    expect(rows()).toEqual([]);
    expect(channel.send).not.toHaveBeenCalled();
  });

  it('sets one route or all three, audits moves, and does not write twice', async () => {
    const first = fakeChannel('50', ChannelType.GuildAnnouncement);
    const audit = fakeChannel('60');
    const shared = fakeChannel('70');
    const guild = fakeGuild([first, audit, shared]);
    client.channels.cache.set(audit.id, audit as never);
    setLogChannel(container.db, guildId, 'config', audit.id, 1);

    const { card } = await open(guild);
    const selected = await selectChannel(guild, card, first.id, 'mod');
    expect(destinations()).toEqual([undefined, audit.id, undefined]);
    const routesAtConfirmation = vi.fn(destinations);
    first.editConfirmation.mockImplementationOnce(async () => {
      routesAtConfirmation();
    });
    const chosen = await press(guild, customId(selected, 'apply'));
    expect(JSON.stringify(chosen.card)).toContain('Set the mod log to <#50>');
    expect(destinations()).toEqual([first.id, audit.id, undefined]);
    expect(first.send).toHaveBeenCalledOnce();
    expect(routesAtConfirmation.mock.results[0]?.value).toEqual([first.id, audit.id, undefined]);
    expect(JSON.stringify(first.editConfirmation.mock.calls)).toContain(
      'was set to receive mod logs',
    );
    expect(JSON.stringify(audit.send.mock.calls)).toContain('set the mod log');

    const all = await selectChannel(guild, chosen.card, shared.id, 'all');
    const allButton = customId(all, 'apply');
    await press(guild, allButton);
    expect(destinations()).toEqual([shared.id, shared.id, shared.id]);
    const again = await press(guild, allButton);
    expect(JSON.stringify(again.card)).toContain('already receives every log');
    expect(shared.send).toHaveBeenCalledOnce();
    expect(audit.send).toHaveBeenCalledTimes(4);
  });

  it('rejects out-of-server and non-text selections, or a channel the bot cannot post in', async () => {
    const foreign = { ...fakeChannel('50'), guildId: '99' };
    const voice = fakeChannel('51', ChannelType.GuildVoice);
    const blocked = fakeChannel('52', ChannelType.GuildText, PermissionFlagsBits.ViewChannel);
    const guild = fakeGuild([foreign, voice, blocked]);
    const { card } = await open(guild);
    for (const id of [foreign.id, voice.id, '55']) {
      const picked = await selectChannel(guild, card, id);
      expect(JSON.stringify(picked)).toContain(
        'Pick a text or announcement channel in this server',
      );
      expect(controls(picked).map((control) => decodeSetupId(control)?.action.kind)).not.toContain(
        'apply',
      );
    }
    const selected = await selectChannel(guild, card, blocked.id);
    const result = await press(guild, customId(selected, 'apply'));
    expect(JSON.stringify(result.card)).toContain('I need View Channel and Send Messages');
    expect(rows()).toEqual([]);
    for (const channel of [foreign, voice, blocked]) expect(channel.send).not.toHaveBeenCalled();
  });

  it.each(['gate', 'honeypot'] as const)(
    'does not use the %s channel for logs, even if claimed mid-send',
    async (feature) => {
      const channel = fakeChannel('50');
      const guild = fakeGuild([channel]);
      client.channels.cache.set(channel.id, channel as never);
      const selected = await selectChannel(guild, (await open(guild)).card, channel.id);
      const apply = customId(selected, 'apply');
      channel.send.mockImplementationOnce(async () => {
        if (feature === 'gate')
          setJoinGate(
            container.db,
            guildId,
            { channelId: channel.id, roleId: '7', messageId: '12' },
            1,
          );
        else setHoneypot(container.db, guildId, channel.id, '12', 1);
        return { id: '11', edit: channel.editConfirmation };
      });
      const raced = await press(guild, apply);
      expect(JSON.stringify(raced.card)).toContain("can't be a log channel");
      expect(destinations()).toEqual([undefined, undefined, undefined]);
      expect(channel.messages.delete).toHaveBeenCalledExactlyOnceWith('11');
      const blocked = await press(guild, apply);
      expect(JSON.stringify(blocked.card)).toContain("can't be a log channel");
      expect(channel.send).toHaveBeenCalledOnce();
    },
  );

  it('applies all message logging modes, warns about coverage and audits only actual changes', async () => {
    const config = fakeChannel('50');
    const source = fakeChannel('60');
    const guild = fakeGuild([config, source]);
    client.channels.cache.set(config.id, config as never);
    setLogChannel(container.db, guildId, 'config', config.id, 1);
    setLogChannel(container.db, guildId, 'mod', '77', 1);
    const { card } = await open(guild);
    const next = await press(guild, customId(card, 'page', 'messages'));
    const mode = customId(next.card, 'mode');
    const invalid = await press(guild, mode, ['bogus']);
    expect(JSON.stringify(invalid.card)).toContain('Pick one of the message logging modes');
    expect(messageLogsMode(container.db, guildId)).toBe('off');

    const metadata = await press(guild, mode, ['metadata']);
    expect(messageLogsMode(container.db, guildId)).toBe('metadata');
    expect(JSON.stringify(metadata.card)).toContain('edits are not logged');
    expect(JSON.stringify(metadata.card)).toContain(
      '**0 of 2** text channels pass the privacy check',
    );
    const content = await press(guild, mode, ['content']);
    expect(messageLogsMode(container.db, guildId)).toBe('content');
    expect(JSON.stringify(content.card)).toContain('Keep the mod log private');
    await press(guild, mode, ['content']);
    await press(guild, mode, ['off']);
    expect(messageLogsMode(container.db, guildId)).toBe('off');
    expect(config.send).toHaveBeenCalledTimes(3);
  });

  it('starts with the bot permissions it lacks, read again on every render', async () => {
    const guild = fakeGuild([], botPermissionBits & ~PermissionFlagsBits.BanMembers);
    const { card } = await open(guild);
    const first = JSON.stringify(card);
    expect(first).toContain('⚠️ **Moderation:** Ban Members');
    expect(first).toContain('⚠️ **Protection:** Ban Members');
    expect(first).not.toContain('**Members and roles:**');
    expect(first).toContain(inviteUrl(appId));
    const messages = await press(guild, customId(card, 'page', 'messages'));
    const done = JSON.stringify((await press(guild, customId(messages.card, 'page', 'done'))).card);
    expect(done).toContain('Needs attention');
    expect(done).toContain('Missing bot permissions: **Ban Members**');

    guild.members.me.permissions = new PermissionsBitField(botPermissionBits);
    const again = JSON.stringify(
      (await press(guild, customId(messages.card, 'page', 'logs'))).card,
    );
    expect(again).toContain('I have every permission Tincazz uses');
    expect(again).not.toContain(inviteUrl(appId));
    expect(rows()).toEqual([]);
  });

  it('shows optional settings and permission blockers without configuring them', async () => {
    const guild = fakeGuild([], 0n);
    setGateAge(container.db, guildId, 7, 'kick', 1);
    addAutoRole(container.db, guildId, '7', 'member', 1);
    const before = rows();
    const { card } = await open(guild);
    const messages = await press(guild, customId(card, 'page', 'messages'));
    const moderation = await press(guild, customId(messages.card, 'page', 'moderation'));
    const text = JSON.stringify(moderation.card);
    expect(text).toContain('**Moderation DMs:** on, with the reason');
    expect(text).toContain('**Ban appeals:** off');
    expect(text).toContain(
      '**Ban Members** is needed to check bans, so no appeal gets through without it',
    );
    expect(text).toContain('/settings escalation add');
    expect(text).toContain('/ban duration');
    expect(text).toContain('**Moderate Members** blocks');
    expect(text).toContain('channel overrides can grant or deny them');
    expect(text).toContain(
      '/purge` needs **View Channel**, **Read Message History** and **Manage Messages**',
    );
    expect(text).not.toContain('**Manage Messages** blocks `/purge`');
    expect(text).not.toContain('**Manage Channels** blocks `/slowmode`');
    expect(text).not.toContain('**Manage Roles** blocks `/lock`');

    const groups = customId(moderation.card, 'group');
    const protection = JSON.stringify((await press(guild, groups, ['protection'])).card);
    expect(protection).toContain('**Manage Roles** is needed to give the verification role');
    expect(protection).toContain(
      '**Account age:** accounts younger than 7 days are kicked on join',
    );
    expect(protection).toContain('**Kick Members**');
    expect(protection).toContain('**View Audit Log** is needed to detect actions outside Tincazz');
    expect(protection).toContain('Owner or highest-role administrators only');
    expect(protection).toContain('/antinuke status');

    const roles = JSON.stringify((await press(guild, groups, ['members'])).card);
    expect(roles).toContain('**Auto-roles:** 1 role for members');
    expect(roles).toContain('**Manage Roles** is needed to give and restore roles');
    const community = JSON.stringify((await press(guild, groups, ['community'])).card);
    expect(community).toContain('**Games:** every channel');
    expect(community).toContain('/settings halloffame set');
    expect(community).toContain('**Manage Roles** is needed to award the role');
    expect(community).toContain('**AI chat:** off');
    expect(community).toContain('`/settings aichat set`');
    expect(community).toContain('This bot has no API key, so AI chat never answers');
    expect(rows()).toEqual(before);
  });

  it('opens on the quick page, whose choices write nothing until Turn on', async () => {
    const channel = fakeChannel('50');
    const guild = fakeGuild([channel]);
    client.channels.cache.set(channel.id, channel as never);
    let { card } = await openQuick(guild);
    expect(JSON.stringify(card)).toContain('Quick setup');
    ({ card } = await press(guild, customId(card, 'qkUse'), ['support']));
    ({ card } = await press(guild, customId(card, 'qkPick'), ['logs', 'joins']));
    const bad = await press(guild, customId(card, 'qkLog'), ['51']);
    expect(JSON.stringify(bad.card)).toContain('Pick a text or announcement channel');
    ({ card } = await press(guild, customId(card, 'qkLog'), ['50']));
    expect(rows()).toEqual([]);
    expect(channel.send).not.toHaveBeenCalled();
    const done = await press(guild, customId(card, 'qkGo'), [], { fromWelcome: true });
    expect(destinations()).toEqual(['50', '50', '50']);
    const text = JSON.stringify(done.card);
    expect(text).toContain('🟢 Join and leave log');
    expect(text).toContain('/tickets setup');
  });
});

describe('welcome controls', () => {
  async function pressWelcome(id: string, values: string[] = [], permissions = manage) {
    const base = makeButton(client, { customId: id, userId: actorId });
    const interaction = {
      ...base,
      guild: fakeGuild(),
      memberPermissions: new PermissionsBitField(permissions),
      isButton: () => values.length === 0,
      isStringSelectMenu: () => values.length > 0,
      values,
    };
    const handler = client.stores.get('interaction-handlers').get('welcome-components');
    const parsed = await handler?.parse(interaction as never);
    if (!parsed?.isSome()) return undefined;
    await handler?.run(interaction as never, parsed.unwrap() as never);
    return base.reply.mock.calls[0]?.[0] as Reply | undefined;
  }

  it('open a private setup card for whoever pressed, and refuse without Manage Server', async () => {
    const quick = await pressWelcome(welcomeControls.quick);
    expect((quick?.flags ?? 0) & MessageFlags.Ephemeral).toBeTruthy();
    expect(JSON.stringify(quick)).toContain('Quick setup');
    expect(JSON.stringify(await pressWelcome(welcomeControls.more))).toContain('Setup · 1. Logs');
    for (const preset of quickPresets) {
      const card = await pressWelcome(welcomeControls.use, [preset]);
      if (!card) throw new Error('No card');
      const action = decodeSetupId(customId(card, 'qkGo'))?.action;
      expect(action).toMatchObject({ kind: 'qkGo', draft: { preset } });
    }
    const denied = await pressWelcome(welcomeControls.quick, [], 0n);
    expect(JSON.stringify(denied)).toContain('Manage Server');
    if (denied) expect(controls(denied)).toEqual([]);
    expect(await pressWelcome('wel:2:quick')).toBeUndefined();
    expect(await pressWelcome(welcomeControls.use, ['bogus'])).toBeUndefined();
    expect(rows()).toEqual([]);
  });
});
