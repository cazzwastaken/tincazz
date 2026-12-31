import { container } from '@sapphire/framework';
import {
  ChannelType,
  Events,
  MessageFlags,
  PermissionFlagsBits,
  PermissionsBitField,
  SlashCommandBuilder,
} from 'discord.js';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import {
  aiChatAllowed,
  aiChatBypassRole,
  aiChatChannelContext,
  aiChatChannels,
  aiChatEnabled,
  aiChatServerInfo,
} from '../src/features/ai-chat/index.js';
import { beginQuarantine } from '../src/features/antinuke/store.js';
import {
  honeypot,
  honeypotNaming,
  incrementKicks,
  setHoneypot,
  setHoneypotRotation,
  setHoneypotRotationBlocked,
} from '../src/features/honeypot/index.js';
import type { LogKind } from '../src/features/logs/config.js';
import {
  escalationLimits,
  escalationRules,
  setEscalationRule,
} from '../src/features/moderation/escalation-rules.js';
import { addAlwaysRole, alwaysRoleIds, whenRunsIdle } from '../src/features/roles/index.js';
import {
  logChannelAlreadySet,
  type SettingsView,
  settingsNeedsManageServer,
  settingsOverviewText,
  settingsSections,
  settingsSectionText,
} from '../src/features/settings/cards.js';
import {
  addGameChannel,
  gameChannelDenied,
  gameChannels,
} from '../src/features/settings/game-channels.js';
import { setStoredPrefix, storedPrefix } from '../src/features/settings/prefix.js';
import {
  addAutoRole,
  autoRoles,
  jackpotRoleId,
  logChannelId,
  messageLogsMode,
  moderationDmDefaults,
  setLogChannel,
} from '../src/features/settings/store.js';
import { testDatabase } from './support/db.js';
import { testEnv } from './support/env.js';
import { makeChatInput, makeMe, makeSelect } from './support/interaction.js';
import { commandGuild } from './support/role-command.js';

let client: ReturnType<typeof createClient>;

beforeAll(async () => {
  client = createClient(testEnv);
  await client.stores.load();
});

beforeEach(() => {
  container.db = testDatabase();
  container.logger = { warn: vi.fn(), info: vi.fn(), error: vi.fn() } as never;
});

function fakeChannel(id: string, bits: bigint = PermissionsBitField.All) {
  const editConfirmation = vi.fn(async (_options: unknown) => undefined);
  return {
    id,
    guildId: '2',
    type: ChannelType.GuildText,
    isSendable: () => true,
    permissionsFor: () => new PermissionsBitField(bits),
    editConfirmation,
    send: vi.fn(async () => ({ id: 'confirmation', edit: editConfirmation })),
  };
}

function logAt(kind: LogKind, id: string) {
  const channel = fakeChannel(id);
  client.channels.cache.set(id, channel as never);
  setLogChannel(container.db, '2', kind, id, 1);
  return channel;
}

async function run(
  group: string | undefined,
  sub: string,
  options: Record<string, unknown> = {},
  extras: { permissions?: bigint; guild?: unknown; highest?: number } = {},
) {
  const { highest = 10, ...rest } = extras;
  const interaction = makeChatInput(client, {
    commandName: 'settings',
    userId: '9',
    subcommand: sub,
    subcommandGroup: group,
    options,
    ...rest,
  });
  (interaction as { member: unknown }).member = {
    roles: { highest: { position: highest } },
    permissions: new PermissionsBitField(rest.permissions ?? PermissionsBitField.All),
  };
  const guild = interaction.guild as { members: object; channels: { cache: Map<string, unknown> } };
  const selectedChannel = options.channel as ReturnType<typeof fakeChannel> | undefined;
  const freshGuild =
    group === 'logs' && sub !== 'clear'
      ? {
          ...guild,
          available: true,
          channels: selectedChannel
            ? { cache: new Map(guild.channels.cache).set(selectedChannel.id, selectedChannel) }
            : guild.channels,
          fetch: vi.fn(async () => undefined),
          members: {
            ...guild.members,
            fetch: vi.fn(async () => ({ permissions: interaction.memberPermissions })),
          },
        }
      : guild;
  client.emit(Events.InteractionCreate, { ...interaction, guild: freshGuild } as never);
  await new Promise((resolve) => setTimeout(resolve, 100));
  const [reply] = (interaction.reply.mock.calls[0] ??
    interaction.editReply.mock.calls[0]) as unknown as [{ flags: number }];
  const [defer] = (interaction.deferReply.mock.calls[0] ?? []) as unknown as [{ flags: number }?];
  return {
    text: JSON.stringify(reply),
    flags: reply.flags | (defer?.flags ?? 0),
    deferred: defer !== undefined && interaction.reply.mock.calls.length === 0,
  };
}

describe('/settings and anti-nuke quarantine', () => {
  it('refuses changes from a quarantined staff member but still shows the settings', async () => {
    beginQuarantine(container.db, { guildId: '2', userId: '9', roleIds: [], now: 1 });
    const changed = await run('logs', 'set', { type: 'economy', channel: fakeChannel('50') });
    expect(changed.text).toContain('Anti-nuke quarantined you');
    expect(logChannelId(container.db, '2', 'economy')).toBeUndefined();
    const shown = await run(undefined, 'show');
    expect(shown.text).not.toContain('Anti-nuke quarantined you');
  });
});

describe('/settings logs', () => {
  it('registers the config route and opt-in message logging modes', () => {
    const builder = new SlashCommandBuilder();
    const registry = {
      registerChatInputCommand: (build: (b: SlashCommandBuilder) => unknown) => build(builder),
    };
    client.stores
      .get('commands')
      .get('settings')
      ?.registerApplicationCommands?.(registry as never);
    const logs = builder.toJSON().options?.find((option) => option.name === 'logs');
    const options = logs && 'options' in logs ? logs.options : undefined;
    expect(options?.find((option) => option.name === 'set')).toMatchObject({
      options: expect.arrayContaining([
        expect.objectContaining({
          name: 'type',
          choices: ['economy', 'mod', 'config', 'all'].map((value) => ({ name: value, value })),
        }),
      ]),
    });
    expect(options?.find((option) => option.name === 'clear')).toMatchObject({
      options: [{ choices: ['economy', 'mod', 'config'].map((value) => ({ name: value, value })) }],
    });
    expect(options?.find((option) => option.name === 'messages')).toMatchObject({
      options: [
        {
          name: 'mode',
          required: true,
          choices: [
            { name: 'Off', value: 'off' },
            { name: 'Deleted messages, without text', value: 'metadata' },
            { name: 'Edits and deletions, with text', value: 'content' },
          ],
        },
      ],
    });
  });

  it('refuses without Manage Server', async () => {
    const result = await run(
      'logs',
      'set',
      { type: 'economy', channel: fakeChannel('50') },
      { permissions: PermissionFlagsBits.SendMessages },
    );
    expect(result.text).toContain(settingsNeedsManageServer);
    expect(result.flags & MessageFlags.Ephemeral).toBeTruthy();
  });

  it('sets the economy log after posting a confirmation there', async () => {
    const channel = fakeChannel('50');
    const result = await run('logs', 'set', { type: 'economy', channel });
    expect(JSON.stringify(channel.send.mock.calls[0])).toContain(
      'Checking this channel for economy logs. Settings have not changed yet.',
    );
    expect(JSON.stringify(channel.editConfirmation.mock.calls)).toContain(
      'This channel was set to receive economy logs',
    );
    expect(logChannelId(container.db, '2', 'economy')).toBe('50');
    expect(result.text).toContain('Set the economy log to <#50>.');
    expect(result.flags & MessageFlags.Ephemeral).toBeTruthy();
  });

  it('rejects a channel it cannot post in', async () => {
    const channel = fakeChannel('50', 0n);
    const result = await run('logs', 'set', { type: 'economy', channel });
    expect(result.text).toContain('I need View Channel and Send Messages');
    expect(logChannelId(container.db, '2', 'economy')).toBeUndefined();
    expect(channel.send).not.toHaveBeenCalled();
  });

  it('changes nothing when the confirmation fails', async () => {
    const channel = fakeChannel('50');
    channel.send.mockRejectedValue(new Error('nope'));
    const result = await run('logs', 'set', { type: 'economy', channel });
    expect(result.text).toContain("I couldn't post in <#50>, so nothing changed.");
    expect(logChannelId(container.db, '2', 'economy')).toBeUndefined();
  });

  it('says so when the channel is already set', async () => {
    setLogChannel(container.db, '2', 'economy', '50', 1);
    const channel = fakeChannel('50');
    const result = await run('logs', 'set', { type: 'economy', channel });
    expect(result.text).toContain(logChannelAlreadySet('economy', '50'));
    expect(channel.send).not.toHaveBeenCalled();
  });

  it('audits a mod move in the config log without notifying the old mod log', async () => {
    const old = logAt('mod', '60');
    const config = logAt('config', '70');
    const channel = fakeChannel('50');
    await run('logs', 'set', { type: 'mod', channel });
    expect(logChannelId(container.db, '2', 'mod')).toBe('50');
    expect(old.send).not.toHaveBeenCalled();
    expect(channel.send).toHaveBeenCalledTimes(1);
    expect(config.send).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(config.send.mock.calls)).toContain('Previously <#60>');
  });

  it('notifies each end of a config move and clear once, even with shared destinations', async () => {
    const old = logAt('config', '60');
    const shared = logAt('mod', '50');
    setLogChannel(container.db, '2', 'economy', '50', 1);

    const moved = await run('logs', 'set', { type: 'config', channel: shared });
    expect(moved.text).toContain('Set the config log to <#50>.');
    expect(logChannelId(container.db, '2', 'config')).toBe('50');
    expect(old.send).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(old.send.mock.calls)).toContain('set the config log to <#50>');
    expect(shared.send).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(shared.editConfirmation.mock.calls)).toContain(
      'was set to receive config logs',
    );

    const cleared = await run('logs', 'clear', { type: 'config' });
    expect(cleared.text).toContain('Cleared the config log.');
    expect(logChannelId(container.db, '2', 'config')).toBeUndefined();
    expect(logChannelId(container.db, '2', 'mod')).toBe('50');
    expect(logChannelId(container.db, '2', 'economy')).toBe('50');
    expect(old.send).toHaveBeenCalledTimes(1);
    expect(shared.send).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(shared.send.mock.calls[1])).toContain('cleared the config log');
  });

  it('uses the set confirmation as the one audit when config shares the new destination', async () => {
    const config = logAt('config', '50');
    await run('logs', 'set', { type: 'economy', channel: config });
    expect(logChannelId(container.db, '2', 'economy')).toBe('50');
    expect(config.send).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(config.editConfirmation.mock.calls)).toContain(
      'was set to receive economy logs',
    );
  });

  it('audits clearing the economy log once, to config only', async () => {
    const economy = logAt('economy', '50');
    const config = logAt('config', '60');
    const result = await run('logs', 'clear', { type: 'economy' });
    expect(result.text).toContain('Cleared the economy log.');
    expect(logChannelId(container.db, '2', 'economy')).toBeUndefined();
    expect(economy.send).not.toHaveBeenCalled();
    expect(config.send).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(config.send.mock.calls)).toContain('cleared the economy log');
  });

  it('explains clearing an unset log', async () => {
    const result = await run('logs', 'clear', { type: 'mod' });
    expect(result.text).toContain("The mod log isn't set.");
  });

  it('shows log settings with warnings', async () => {
    setLogChannel(container.db, '2', 'economy', '77', 1);
    const result = await run(undefined, 'show', { section: 'logs' });
    expect(result.text).toContain('**Economy log:**');
    expect(result.text).toContain('⚠️ channel no longer exists');
    expect(result.text).toContain('**Mod log:** not set');
    expect(result.text).toContain('**Config log:** not set');
    const overview = await run(undefined, 'show');
    expect(overview.text).toContain('⚠️ Economy log <#77>: channel no longer exists');
    expect(overview.text).toContain('⚪ **Message logging:** off');
    expect(overview.text).toContain('⚪ **Auto-roles:** none');
  });

  it('shows a healthy log channel without warning', async () => {
    setLogChannel(container.db, '2', 'mod', '50', 1);
    const guild = {
      id: '2',
      ownerId: '0',
      channels: { cache: new Map([['50', fakeChannel('50')]]) },
      roles: { cache: new Map() },
      members: { me: makeMe() },
    };
    const result = await run(undefined, 'show', { section: 'logs' }, { guild });
    expect(result.text).toContain('**Mod log:** <#50>');
    expect(result.text).not.toContain('⚠️');
  });

  it('audits opt-in mode changes in config only, and shows the active mode', async () => {
    const config = logAt('config', '50');
    const mod = logAt('mod', '60');
    const result = await run('logs', 'messages', { mode: 'metadata' });
    expect(result.text).toContain('Message logging is now **deleted messages, without text**.');
    expect(result.text).toContain('edits are not logged');
    expect(result.flags & MessageFlags.Ephemeral).toBeTruthy();
    const content = await run('logs', 'messages', { mode: 'content' });
    expect(content.text).toContain('available text, links and files');
    expect(content.text).toContain('Attach Files');
    const show = await run(undefined, 'show', { section: 'moderation' });
    expect(show.text).toContain('**Message logging:** edits and deletions, with text');
    const unchanged = await run('logs', 'messages', { mode: 'content' });
    expect(unchanged.text).toContain('already **edits and deletions, with text**');
    await run('logs', 'messages', { mode: 'off' });
    expect(messageLogsMode(container.db, '2')).toBe('off');
    expect(config.send).toHaveBeenCalledTimes(3);
    expect(JSON.stringify(config.send.mock.calls[0])).toContain('from **off** to **metadata**');
    expect(JSON.stringify(config.send.mock.calls[1])).toContain('from **metadata** to **content**');
    expect(JSON.stringify(config.send.mock.calls[2])).toContain('from **content** to **off**');
    expect(mod.send).not.toHaveBeenCalled();
  });

  it('turns the join and leave log on and off, warning when there is no mod log', async () => {
    const config = logAt('config', '50');
    const denied = await run('logs', 'joins', { enabled: true }, { permissions: 0n });
    expect(denied.text).toContain(settingsNeedsManageServer);
    expect((await run('logs', 'joins', { enabled: false })).text).toContain('already **off**');
    expect(config.send).not.toHaveBeenCalled();

    const on = await run('logs', 'joins', { enabled: true });
    expect(on.text).toContain('is now **on**');
    expect(on.text).toContain('Set a mod log with `/settings logs set`');
    expect((await run(undefined, 'show', { section: 'moderation' })).text).toMatch(
      /\*\*Join and leave log:\*\* on.*⚠️ No mod log is set, so no join/u,
    );
    logAt('mod', '60');
    expect((await run('logs', 'joins', { enabled: false })).text).toContain('is now **off**');
    expect((await run('logs', 'joins', { enabled: true })).text).not.toContain('Set a mod log');
    expect(config.send).toHaveBeenCalledTimes(3);
    expect(JSON.stringify(config.send.mock.calls[0])).toContain('Join and leave log turned on');
  });

  it('reports how many channels pass the privacy check when logging turns on', async () => {
    logAt('mod', '60');
    const source = {
      ...fakeChannel('70'),
      flags: { any: () => false },
      nsfw: false,
      permissionOverwrites: { cache: new Map() },
    };
    const guild = {
      id: '2',
      available: true,
      channels: { cache: new Map([['70', source]]) },
      roles: { cache: new Map() },
      members: { me: makeMe(), cache: new Map() },
    };
    const result = await run('logs', 'messages', { mode: 'metadata' }, { guild });
    expect(result.text).toContain('**0 of 1** text channels pass the privacy check');
    expect(result.text).toContain('⚠️');
  });

  it('sets every log to one channel with one confirmation', async () => {
    const old = logAt('config', '40');
    logAt('mod', '50');
    const channel = fakeChannel('50');
    const result = await run('logs', 'set', { type: 'all', channel });
    expect(result.text).toContain('Set the economy and config logs to <#50>.');
    expect(result.text).toContain('The others were already there.');
    expect(channel.send).toHaveBeenCalledOnce();
    expect(JSON.stringify(channel.editConfirmation.mock.calls)).toContain(
      'was set to receive economy and config logs',
    );
    for (const kind of ['mod', 'config', 'economy'] as const) {
      expect(logChannelId(container.db, '2', kind)).toBe('50');
    }
    // The old config log hears about both moves.
    expect(old.send).toHaveBeenCalledTimes(2);
    const again = await run('logs', 'set', { type: 'all', channel });
    expect(again.text).toContain('already receives every log');
    expect(channel.send).toHaveBeenCalledOnce();
  });

  it('requires Manage Server to enable message logging', async () => {
    const config = logAt('config', '50');
    const denied = await run('logs', 'messages', { mode: 'content' }, { permissions: 0n });
    expect(denied.text).toContain(settingsNeedsManageServer);
    expect(messageLogsMode(container.db, '2')).toBe('off');
    expect(config.send).not.toHaveBeenCalled();
  });
});

function fakeRole(id: string, position = 3, extra: Record<string, unknown> = {}) {
  return {
    id,
    guild: { id: '2' },
    position,
    managed: false,
    permissions: { bitfield: 0n },
    ...extra,
  };
}

function guildWithBot(botHighest = 8, roleIds: string[] = []) {
  return {
    id: '2',
    ownerId: '0',
    channels: { cache: new Map() },
    roles: { cache: new Map(roleIds.map((id) => [id, fakeRole(id)])) },
    members: {
      me: {
        id: 'me',
        roles: { highest: { position: botHighest } },
        permissions: new PermissionsBitField(PermissionFlagsBits.ManageRoles),
      },
    },
  };
}

describe('/settings prefix', () => {
  it('sets a server prefix, logs it and answers privately', async () => {
    const log = logAt('config', '60');
    const result = await run('prefix', 'set', { prefix: ' t! ' });
    expect(result.flags & MessageFlags.Ephemeral).toBe(MessageFlags.Ephemeral);
    expect(result.text).toContain('Prefix commands here now start with `t!`');
    expect(result.text).toContain('`?` no longer runs them');
    expect(storedPrefix(container.db, '2')).toBe('t!');
    expect(log.send).toHaveBeenCalledTimes(1);
    const logged = JSON.stringify(log.send.mock.calls);
    expect(logged).toContain('set the prefix for prefix commands to `t!`');
    expect(logged).toContain('Previously `?` (the default)');
  });

  it('refuses a bad prefix, explaining the rule, and stores nothing', async () => {
    for (const prefix of ['/', '@!', 'tc', '!!!!!!', '! !']) {
      const result = await run('prefix', 'set', { prefix });
      expect(result.text, prefix).toContain('A prefix is 1 to 5 characters');
      expect(result.flags & MessageFlags.Ephemeral).toBe(MessageFlags.Ephemeral);
    }
    expect(storedPrefix(container.db, '2')).toBeUndefined();
  });

  it('says so when the prefix is already in use', async () => {
    const unset = await run('prefix', 'set', { prefix: '?' });
    expect(unset.text).toContain('Prefix commands here already use `?`.');
    await run('prefix', 'set', { prefix: '!' });
    const again = await run('prefix', 'set', { prefix: '!' });
    expect(again.text).toContain('Prefix commands here already use `!`.');
  });

  it('clears back to the default, also when the default is set, and logs it', async () => {
    const log = logAt('config', '60');
    const unset = await run('prefix', 'clear');
    expect(unset.text).toContain('This server already uses the default prefix `?`.');
    await run('prefix', 'set', { prefix: '!' });
    const cleared = await run('prefix', 'clear');
    expect(cleared.text).toContain('use the default `?` again');
    expect(storedPrefix(container.db, '2')).toBeUndefined();
    await run('prefix', 'set', { prefix: '$' });
    const viaDefault = await run('prefix', 'set', { prefix: '?' });
    expect(viaDefault.text).toContain('use the default `?` again');
    expect(storedPrefix(container.db, '2')).toBeUndefined();
    const logged = JSON.stringify(log.send.mock.calls);
    expect(logged).toContain('reset the prefix for prefix commands to the default `?` (was `!`)');
    expect(logged).toContain('(was `$`)');
    expect(log.send).toHaveBeenCalledTimes(4);
  });

  it('refuses a quarantined staff member and members without Manage Server', async () => {
    const denied = await run(
      'prefix',
      'set',
      { prefix: '!' },
      { permissions: PermissionFlagsBits.SendMessages },
    );
    expect(denied.text).toContain(settingsNeedsManageServer);
    beginQuarantine(container.db, { guildId: '2', userId: '9', roleIds: [], now: 1 });
    const quarantined = await run('prefix', 'set', { prefix: '!' });
    expect(quarantined.text).toContain('Anti-nuke quarantined you');
    expect(quarantined.text).toContain('send `?antinuke restore`');
    expect(storedPrefix(container.db, '2')).toBeUndefined();
  });

  it('names the server prefix in the quarantine refusal', async () => {
    setStoredPrefix(container.db, '2', '!', 1);
    beginQuarantine(container.db, { guildId: '2', userId: '9', roleIds: [], now: 1 });
    const quarantined = await run('prefix', 'clear');
    expect(quarantined.text).toContain('send `!antinuke restore`');
    expect(storedPrefix(container.db, '2')).toBe('!');
  });

  it('shows the prefix in /settings show', async () => {
    setStoredPrefix(container.db, '2', 't!', 1);
    const shown = await run(undefined, 'show', { section: 'community' });
    expect(shown.text).toContain('**Command prefix:** `t!` (default `?`)');
  });
});

describe('/settings jackpot', () => {
  it('sets the jackpot role', async () => {
    const result = await run('jackpot', 'set', { role: fakeRole('5') }, { guild: guildWithBot() });
    expect(result.text).toContain('Gamba jackpot winners will get <@&5>.');
    expect(jackpotRoleId(container.db, '2')).toBe('5');
  });

  it('rejects a role the bot cannot hand out', async () => {
    const result = await run(
      'jackpot',
      'set',
      { role: fakeRole('5', 9) },
      { guild: guildWithBot() },
    );
    expect(result.text).toContain('That role is at or above my highest role.');
    expect(jackpotRoleId(container.db, '2')).toBeUndefined();
  });

  it('says so when the role is already set', async () => {
    await run('jackpot', 'set', { role: fakeRole('5') }, { guild: guildWithBot() });
    const result = await run('jackpot', 'set', { role: fakeRole('5') }, { guild: guildWithBot() });
    expect(result.text).toContain('<@&5> is already the jackpot role.');
  });

  it('clears the role, and explains clearing an unset one', async () => {
    const log = logAt('config', '60');
    const unset = await run('jackpot', 'clear');
    expect(unset.text).toContain("The jackpot role isn't set.");
    await run('jackpot', 'set', { role: fakeRole('5') }, { guild: guildWithBot() });
    const result = await run('jackpot', 'clear');
    expect(result.text).toContain('Gamba jackpots no longer give a role.');
    expect(jackpotRoleId(container.db, '2')).toBeUndefined();
    expect(log.send).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(log.send.mock.calls)).toContain('set the jackpot role to <@&5>');
    expect(JSON.stringify(log.send.mock.calls)).toContain('cleared the jackpot role (was <@&5>)');
  });
});

describe('/settings autorole', () => {
  it('adds a role and logs to config rather than mod', async () => {
    const config = logAt('config', '60');
    const mod = logAt('mod', '61');
    const result = await run('autorole', 'add', { role: fakeRole('5') }, { guild: guildWithBot() });
    expect(result.text).toContain('New members will get <@&5>.');
    expect(autoRoles(container.db, '2', 'member')).toEqual(['5']);
    expect(config.send).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(config.send.mock.calls)).toContain('Auto-role added');
    expect(mod.send).not.toHaveBeenCalled();
  });

  it('adds a bot role when target is bots', async () => {
    const result = await run(
      'autorole',
      'add',
      { role: fakeRole('5'), target: 'bot' },
      { guild: guildWithBot() },
    );
    expect(result.text).toContain('New bots will get <@&5>.');
    expect(autoRoles(container.db, '2', 'bot')).toEqual(['5']);
  });

  it.each([
    ['at or above the bot', fakeRole('5', 9), 'That role is at or above my highest role.'],
    ['at or above the invoker', fakeRole('5', 7), 'That role is at or above your highest role.'],
    ['managed', fakeRole('5', 3, { managed: true }), 'That role is managed by an integration.'],
    [
      'dangerous',
      fakeRole('5', 3, { permissions: { bitfield: PermissionFlagsBits.Administrator } }),
      "That role has moderator permissions, so it can't be an auto-role.",
    ],
  ])('rejects a role %s', async (_name, role, text) => {
    const result = await run('autorole', 'add', { role }, { guild: guildWithBot(), highest: 6 });
    expect(result.text).toContain(text);
    expect(autoRoles(container.db, '2', 'member')).toEqual([]);
  });

  it('says so when the role already exists', async () => {
    addAutoRole(container.db, '2', '5', 'member', 1);
    const result = await run('autorole', 'add', { role: fakeRole('5') }, { guild: guildWithBot() });
    expect(result.text).toContain('<@&5> is already an auto-role for members.');
  });

  it('refuses past ten roles', async () => {
    for (let i = 0; i < 10; i++) addAutoRole(container.db, '2', `r${i}`, 'bot', i);
    const result = await run(
      'autorole',
      'add',
      { role: fakeRole('5'), target: 'bot' },
      { guild: guildWithBot() },
    );
    expect(result.text).toContain('You can have at most 10 auto-roles for bots.');
  });

  it('removes a role', async () => {
    addAutoRole(container.db, '2', '5', 'member', 1);
    const result = await run('autorole', 'remove', { role: fakeRole('5') });
    expect(result.text).toContain('<@&5> is no longer given to new members.');
    expect(autoRoles(container.db, '2', 'member')).toEqual([]);
  });

  it('explains removing a role that is not listed', async () => {
    const result = await run('autorole', 'remove', { role: fakeRole('5'), target: 'bot' });
    expect(result.text).toContain("<@&5> isn't an auto-role for bots.");
  });

  it('shows auto-roles with problems', async () => {
    addAutoRole(container.db, '2', '5', 'member', 1);
    addAutoRole(container.db, '2', '6', 'bot', 1);
    const guild = guildWithBot(4, ['5']);
    guild.roles.cache.set('6', fakeRole('6', 9) as never);
    guild.roles.cache.set('5', fakeRole('5', 2) as never);
    const result = await run(undefined, 'show', { section: 'members' }, { guild });
    expect(result.text).toContain('<@&5>');
    expect(result.text).not.toContain('<@&5> ⚠️');
    expect(result.text).toContain('<@&6> ⚠️ That role is at or above my highest role.');
  });

  it('flags an auto-role that gained moderator permissions in show', async () => {
    addAutoRole(container.db, '2', '5', 'member', 1);
    const guild = guildWithBot(4);
    guild.roles.cache.set(
      '5',
      fakeRole('5', 2, { permissions: { bitfield: PermissionFlagsBits.Administrator } }) as never,
    );
    const result = await run(undefined, 'show', { section: 'members' }, { guild });
    expect(result.text).toContain(
      "<@&5> ⚠️ That role has moderator permissions, so it can't be an auto-role.",
    );
  });

  it('flags a deleted auto-role in show', async () => {
    addAutoRole(container.db, '2', '7', 'member', 1);
    const result = await run(undefined, 'show', { section: 'members' }, { guild: guildWithBot() });
    expect(result.text).toContain('<@&7> ⚠️ role no longer exists');
  });
});

describe('/settings games', () => {
  it('lists the allowed channel and pauses the games when it is removed', async () => {
    const log = logAt('config', '60');
    const channel = fakeChannel('c1');
    const allow = await run('games', 'add', { channel });
    expect(allow.text).toContain('limited to <#c1>');
    expect(gameChannels(container.db, '2')).toEqual(['c1']);

    const again = await run('games', 'add', { channel });
    expect(again.text).toContain('already a game channel');

    const show = await run(undefined, 'show', { section: 'community' });
    expect(show.text).toContain('**Game channels:** <#c1>');

    const remove = await run('games', 'remove', { channel });
    expect(remove.text).toContain('Games are paused until you add a channel with');
    expect(remove.text).toContain('/settings games reset');
    expect(gameChannels(container.db, '2')).toEqual([]);
    expect(gameChannelDenied(container.db, '2', 'c1')).toContain('Games are paused');

    const paused = await run(undefined, 'show', { section: 'community' });
    expect(paused.text).toContain('**Game channels:** none: games are paused');

    const missing = await run('games', 'remove', { channel });
    expect(missing.text).toContain("isn't a game channel");

    const reset = await run('games', 'reset');
    expect(reset.text).toContain('Games can be played in every channel again.');
    expect(gameChannelDenied(container.db, '2', 'c1')).toBeUndefined();
    const unrestricted = await run(undefined, 'show', { section: 'community' });
    expect(unrestricted.text).toContain('**Game channels:** every channel');
    expect(log.send).toHaveBeenCalledTimes(3);
    expect(JSON.stringify(log.send.mock.calls)).toContain('Game channel allowed');
    expect(JSON.stringify(log.send.mock.calls)).toContain('Game channel removed');
    expect(JSON.stringify(log.send.mock.calls)).toContain('Game channels reset');
  });

  it('resets the list and needs Manage Server', async () => {
    addGameChannel(container.db, '2', 'c1', 1);
    const reset = await run('games', 'reset');
    expect(reset.text).toContain('Games can be played in every channel again.');
    expect(gameChannels(container.db, '2')).toEqual([]);
    const again = await run('games', 'reset');
    expect(again.text).toContain('Games are already allowed in every channel.');
    const denied = await run('games', 'add', { channel: fakeChannel('c2') }, { permissions: 0n });
    expect(denied.text).toContain(settingsNeedsManageServer);
    expect(gameChannels(container.db, '2')).toEqual([]);
  });
});

describe('/settings aichat', () => {
  it('is off by default, turns on for every channel and then limits to a channel', async () => {
    const log = logAt('config', '60');
    expect(aiChatEnabled(container.db, '2')).toBe(false);
    expect(aiChatAllowed(container.db, '2', 'c1')).toBe(false);

    const on = await run('aichat', 'set', { enabled: true });
    expect(on.text).toContain('AI chat is on in every channel');
    expect(aiChatAllowed(container.db, '2', 'c1')).toBe(true);
    expect((await run('aichat', 'set', { enabled: true })).text).toContain('already on');

    const channel = fakeChannel('c1');
    expect((await run('aichat', 'add', { channel })).text).toContain('limited to <#c1>');
    expect((await run('aichat', 'add', { channel })).text).toContain('already an AI chat channel');
    expect(aiChatChannels(container.db, '2')).toEqual(['c1']);
    expect(aiChatAllowed(container.db, '2', 'c1')).toBe(true);
    expect(aiChatAllowed(container.db, '2', 'c2')).toBe(false);

    const show = await run(undefined, 'show', { section: 'community' });
    expect(show.text).toContain('**AI chat:** on in <#c1>');

    const removed = await run('aichat', 'remove', { channel });
    expect(removed.text).toContain('answers in every channel');
    expect((await run('aichat', 'remove', { channel })).text).toContain("isn't an AI chat channel");

    expect((await run('aichat', 'set', { enabled: false })).text).toContain('AI chat is off');
    expect(aiChatAllowed(container.db, '2', 'c1')).toBe(false);
    const sent = JSON.stringify(log.send.mock.calls);
    expect(sent).toContain('AI chat turned on');
    expect(sent).toContain('AI chat channel added');
    expect(sent).toContain('AI chat channel removed');
    expect(sent).toContain('AI chat turned off');
  });

  it('sets, refuses @everyone, shows, logs and clears the bypass role', async () => {
    const log = logAt('config', '60');
    const holder = { roles: { cache: new Set(['5']) } };
    expect((await run('aichat', 'bypass')).text).toContain('no AI chat bypass role to clear');
    expect((await run('aichat', 'bypass', { role: fakeRole('2') })).text).toContain('@everyone');
    expect(aiChatBypassRole(container.db, '2')).toBeUndefined();

    const set = await run('aichat', 'bypass', { role: fakeRole('5') });
    expect(set.text).toContain('it applies once you list channels');
    expect(set.flags & MessageFlags.Ephemeral).toBeTruthy();
    expect((await run('aichat', 'bypass', { role: fakeRole('5') })).text).toContain(
      'already the AI chat bypass role',
    );
    await run('aichat', 'set', { enabled: true });
    await run('aichat', 'add', { channel: fakeChannel('c1') });
    expect(aiChatAllowed(container.db, '2', 'c2', null, holder)).toBe(true);
    expect(aiChatAllowed(container.db, '2', 'c2', null, { roles: { cache: new Set() } })).toBe(
      false,
    );

    const show = await run(undefined, 'show', { section: 'community' });
    expect(show.text).toContain('**AI chat bypass role:** <@&5>');

    const denied = await run('aichat', 'bypass', {}, { permissions: 0n });
    expect(denied.text).toContain(settingsNeedsManageServer);
    expect(aiChatBypassRole(container.db, '2')).toBe('5');

    expect((await run('aichat', 'bypass')).text).toContain('Cleared the AI chat bypass role');
    expect(aiChatAllowed(container.db, '2', 'c2', null, holder)).toBe(false);
    const sent = JSON.stringify(log.send.mock.calls);
    expect(sent).toContain('AI chat bypass role set');
    expect(sent).toContain('AI chat bypass role cleared');
  });

  it('turns reading recent messages on and off, logs it and shows it on the card', async () => {
    const log = logAt('config', '60');
    expect(aiChatChannelContext(container.db, '2')).toBe(false);
    const on = await run('aichat', 'context', { enabled: true });
    expect(on.text).toContain('read the last');
    expect(aiChatChannelContext(container.db, '2')).toBe(true);
    expect((await run('aichat', 'context', { enabled: true })).text).toContain('already on');
    const show = await run(undefined, 'show', { section: 'community' });
    expect(show.text).toContain('**AI chat reads recent messages:** on');
    expect((await run('aichat', 'context', { enabled: false })).text).toContain('no longer');
    expect(JSON.stringify(log.send.mock.calls)).toContain('channel context turned on');
    const denied = await run('aichat', 'context', { enabled: true }, { permissions: 0n });
    expect(denied.text).toContain(settingsNeedsManageServer);
  });

  it('turns server lookups on and off, logs it and shows it on the card', async () => {
    const log = logAt('config', '60');
    const on = await run('aichat', 'serverinfo', { enabled: true });
    expect(on.text).toContain('sent to the AI provider');
    expect(on.text).toContain('Warnings, timeouts and bans are never read');
    expect(aiChatServerInfo(container.db, '2')).toBe(true);
    expect((await run('aichat', 'serverinfo', { enabled: true })).text).toContain('already on');
    const show = await run(undefined, 'show', { section: 'community' });
    expect(show.text).toContain('**AI chat looks up the server:** on');
    const denied = await run('aichat', 'serverinfo', { enabled: false }, { permissions: 0n });
    expect(denied.text).toContain(settingsNeedsManageServer);
    expect(aiChatServerInfo(container.db, '2')).toBe(true);
    expect((await run('aichat', 'serverinfo', { enabled: false })).text).toContain('no longer');
    expect(aiChatServerInfo(container.db, '2')).toBe(false);
    const sent = JSON.stringify(log.send.mock.calls);
    expect(sent).toContain('server lookups turned on');
    expect(sent).toContain('server lookups turned off');
  });

  it('warns on the card when it is on but the bot has no API key', async () => {
    await run('aichat', 'set', { enabled: true });
    const show = await run(undefined, 'show', { section: 'community' });
    expect(show.text).toContain('no API key is set');
  });

  it('needs Manage Server', async () => {
    const denied = await run('aichat', 'set', { enabled: true }, { permissions: 0n });
    expect(denied.text).toContain(settingsNeedsManageServer);
    expect(aiChatEnabled(container.db, '2')).toBe(false);
  });
});

describe('/settings honeypot', () => {
  function honeypotGuild(
    meBits: bigint = PermissionFlagsBits.BanMembers | PermissionFlagsBits.ManageRoles,
    channels = new Map<string, unknown>(),
  ) {
    return {
      id: '2',
      ownerId: '0',
      channels: { cache: channels },
      roles: { cache: new Map() },
      members: {
        me: {
          id: 'me',
          roles: { highest: { position: 8 } },
          permissions: new PermissionsBitField(meBits),
        },
      },
    };
  }

  function honeypotChannel(id: string) {
    const channel = {
      ...fakeChannel(id),
      send: vi.fn(async () => ({ id: `card-${id}` })),
      messages: { edit: vi.fn(async () => ({})), delete: vi.fn(async () => undefined) },
    };
    client.channels.cache.set(id, channel as never);
    return channel;
  }

  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  it('refuses staff without Ban Members, posting nothing', async () => {
    const channel = honeypotChannel('70');
    const result = await run(
      'honeypot',
      'set',
      { channel },
      { guild: honeypotGuild(), permissions: PermissionFlagsBits.ManageGuild },
    );
    expect(result.text).toContain('Ban Members');
    expect(channel.send).not.toHaveBeenCalled();
    expect(honeypot(container.db, '2').channelId).toBeUndefined();
  });

  it('refuses Ban Members granted only in the channel', async () => {
    const channel = honeypotChannel('70');
    const interaction = makeChatInput(client, {
      commandName: 'settings',
      userId: '9',
      subcommand: 'set',
      subcommandGroup: 'honeypot',
      options: { channel },
      guild: honeypotGuild(),
    });
    (interaction as { member: unknown }).member = {
      roles: { highest: { position: 10 } },
      permissions: new PermissionsBitField(PermissionFlagsBits.ManageGuild),
    };
    client.emit(Events.InteractionCreate, interaction as never);
    await wait(100);
    expect(JSON.stringify(interaction.reply.mock.calls[0])).toContain('Ban Members');
    expect(channel.send).not.toHaveBeenCalled();
  });

  it('sets the honeypot, posts the card and logs it', async () => {
    const log = logAt('config', '60');
    const channel = honeypotChannel('70');
    const result = await run('honeypot', 'set', { channel }, { guild: honeypotGuild() });
    expect(result.text).toContain('Set the honeypot to <#70>.');
    expect(result.flags & MessageFlags.Ephemeral).toBeTruthy();
    // Deferred before the card is posted, which can wait on a rate limit past 3 s.
    expect(result.deferred).toBe(true);
    const posted = JSON.stringify(channel.send.mock.calls[0]);
    expect(posted).toContain('DO NOT SEND MESSAGES IN THIS CHANNEL');
    expect(posted).toContain('🍯 Kicks: 0');
    expect(honeypot(container.db, '2')).toEqual({
      channelId: '70',
      messageId: 'card-70',
      kicks: 0,
    });
    await wait(50);
    expect(JSON.stringify(log.send.mock.calls)).toContain('<@9> set the honeypot to <#70>');
  });

  it('moves the honeypot, keeps the kicks and deletes the old card after storing the new one', async () => {
    const log = logAt('config', '60');
    const old = honeypotChannel('69');
    setHoneypot(container.db, '2', '69', 'card-69', 1);
    for (let i = 0; i < 4; i++) incrementKicks(container.db, '2', 2);
    let storedAtDelete: string | undefined;
    old.messages.delete.mockImplementation(async () => {
      storedAtDelete = honeypot(container.db, '2').messageId;
      return undefined;
    });
    const channel = honeypotChannel('70');
    await run('honeypot', 'set', { channel }, { guild: honeypotGuild() });
    await wait(50);
    expect(old.messages.delete).toHaveBeenCalledWith('card-69');
    expect(storedAtDelete).toBe('card-70');
    expect(JSON.stringify(channel.send.mock.calls[0])).toContain('🍯 Kicks: 4');
    expect(JSON.stringify(log.send.mock.calls)).toContain('Previously <#69>');
  });

  it('says so when the channel is already the honeypot', async () => {
    setHoneypot(container.db, '2', '70', 'card-70', 1);
    const channel = honeypotChannel('70');
    const result = await run('honeypot', 'set', { channel }, { guild: honeypotGuild() });
    expect(result.text).toContain('<#70> is already the honeypot.');
    expect(channel.send).not.toHaveBeenCalled();
  });

  it('reports a failed card check when set to the same channel', async () => {
    setHoneypot(container.db, '2', '70', 'card-70', 1);
    const channel = honeypotChannel('70');
    channel.messages.edit.mockRejectedValue({ code: 50013 });
    const result = await run('honeypot', 'set', { channel }, { guild: honeypotGuild() });
    expect(result.text).toContain(
      "I couldn't check or re-post the honeypot card in <#70>. Make sure I can view, send and manage messages there.",
    );
    expect(result.text).not.toContain('is already the honeypot');
    expect(channel.send).not.toHaveBeenCalled();
  });

  it('re-posts a missing card when set to the same channel', async () => {
    setHoneypot(container.db, '2', '70', 'card-old', 1);
    const channel = honeypotChannel('70');
    channel.messages.edit.mockRejectedValue({ code: 10008 });
    const result = await run('honeypot', 'set', { channel }, { guild: honeypotGuild() });
    expect(result.text).toContain('Re-posted the honeypot card in <#70>.');
    expect(honeypot(container.db, '2').messageId).toBe('card-70');
  });

  it.each([
    [
      'a voice channel',
      { type: ChannelType.GuildVoice },
      undefined,
      'Pick a text or announcement channel.',
    ],
    [
      'without Manage Messages',
      {
        permissionsFor: () =>
          new PermissionsBitField(
            PermissionFlagsBits.ViewChannel | PermissionFlagsBits.SendMessages,
          ),
      },
      undefined,
      'I need View Channel, Send Messages and Manage Messages in <#70>.',
    ],
    [
      'without Ban Members',
      {},
      PermissionFlagsBits.ManageRoles,
      'I need the Ban Members permission.',
    ],
  ])('rejects %s', async (_name, overrides, meBits, message) => {
    const channel = { ...honeypotChannel('70'), ...overrides };
    const result = await run('honeypot', 'set', { channel }, { guild: honeypotGuild(meBits) });
    expect(result.text).toContain(message);
    expect(honeypot(container.db, '2').channelId).toBeUndefined();
    expect(channel.send).not.toHaveBeenCalled();
  });

  it('refuses a log channel or a game channel as the honeypot', async () => {
    setLogChannel(container.db, '2', 'config', '70', 1);
    const a = await run(
      'honeypot',
      'set',
      { channel: honeypotChannel('70') },
      { guild: honeypotGuild() },
    );
    expect(a.text).toContain("<#70> is a log channel, so it can't be the honeypot.");
    addGameChannel(container.db, '2', '71', 1);
    const b = await run(
      'honeypot',
      'set',
      { channel: honeypotChannel('71') },
      { guild: honeypotGuild() },
    );
    expect(b.text).toContain("<#71> is a game channel, so it can't be the honeypot.");
    expect(honeypot(container.db, '2').channelId).toBeUndefined();
  });

  it('refuses the honeypot as a log channel or a game channel', async () => {
    setHoneypot(container.db, '2', '70', 'card-70', 1);
    const a = await run('logs', 'set', { type: 'config', channel: fakeChannel('70') });
    expect(a.text).toContain("<#70> is the honeypot channel, so it can't be a log channel.");
    expect(logChannelId(container.db, '2', 'config')).toBeUndefined();
    const b = await run('games', 'add', { channel: fakeChannel('70') });
    expect(b.text).toContain("<#70> is the honeypot channel, so it can't be a game channel.");
    expect(gameChannels(container.db, '2')).toEqual([]);
  });

  it('changes nothing when the card cannot be posted', async () => {
    const channel = honeypotChannel('70');
    channel.send.mockRejectedValue(new Error('nope'));
    const result = await run('honeypot', 'set', { channel }, { guild: honeypotGuild() });
    expect(result.text).toContain("I couldn't post in <#70>, so nothing changed.");
    expect(honeypot(container.db, '2').channelId).toBeUndefined();
  });

  it('clears the honeypot, keeps the kicks, deletes the card and logs it', async () => {
    const log = logAt('config', '60');
    const channel = honeypotChannel('70');
    setHoneypot(container.db, '2', '70', 'card-70', 1);
    for (let i = 0; i < 4; i++) incrementKicks(container.db, '2', 2);
    const result = await run('honeypot', 'clear', {}, { guild: honeypotGuild() });
    expect(result.text).toContain('Cleared the honeypot. The kick total is kept.');
    await wait(50);
    expect(channel.messages.delete).toHaveBeenCalledWith('card-70');
    expect(honeypot(container.db, '2')).toEqual({
      channelId: undefined,
      messageId: undefined,
      kicks: 4,
      lastCaughtAt: 2,
    });
    expect(JSON.stringify(log.send.mock.calls)).toContain('<@9> cleared the honeypot (was <#70>)');
  });

  it('turns the name rotation off on a move or a clear, and says so', async () => {
    const channel = honeypotChannel('70');
    setHoneypot(container.db, '2', '69', 'card-69', 1);
    honeypotChannel('69');
    setHoneypotRotation(container.db, '2', 'daily', 1);
    const moved = await run('honeypot', 'set', { channel }, { guild: honeypotGuild() });
    expect(moved.text).toContain('Its name rotation is off now');
    expect(honeypotNaming(container.db, '2').rotation).toBe('off');
    setHoneypotRotation(container.db, '2', 'weekly', 2);
    const cleared = await run('honeypot', 'clear', {}, { guild: honeypotGuild() });
    expect(cleared.text).toContain('Its name rotation is off now');
    expect(honeypotNaming(container.db, '2').rotation).toBe('off');
    // Without a rotation, the replies stay as they were.
    const again = await run('honeypot', 'set', { channel }, { guild: honeypotGuild() });
    expect(again.text).not.toContain('rotation');
  });

  it('lists a refused scheduled rename in show until it is cleared', async () => {
    const channels = new Map<string, unknown>([['70', honeypotChannel('70')]]);
    setHoneypot(container.db, '2', '70', 'card-70', 1);
    setHoneypotRotation(container.db, '2', 'daily', 1);
    const guild = honeypotGuild(undefined, channels);
    const show = () => run(undefined, 'show', { section: 'protection' }, { guild });
    const refused = 'its last scheduled rename failed';
    expect((await show()).text).not.toContain(refused);
    setHoneypotRotationBlocked(container.db, '2', true, 2);
    expect((await show()).text).toContain(`daily ⚠️ ${refused}`);
    // The overview lists it first, with the command that changes it.
    expect((await run(undefined, 'show', {}, { guild })).text).toContain(
      `its daily rename can't happen: ${refused}`,
    );
    setHoneypotRotationBlocked(container.db, '2', false, 3);
    expect((await show()).text).not.toContain(refused);
  });

  it('autocompletes honeypot names from the list', async () => {
    const respond = vi.fn(async (_choices: unknown) => undefined);
    const interaction = {
      isAutocomplete: () => true,
      isChatInputCommand: () => false,
      isContextMenuCommand: () => false,
      isMessageComponent: () => false,
      isModalSubmit: () => false,
      commandName: 'settings',
      commandId: '1',
      client,
      guildId: '2',
      guild: null,
      user: { id: '9' },
      options: {
        getFocused: () => ({ name: 'name', value: 'Chat' }),
        getSubcommandGroup: () => 'honeypot',
      },
      respond,
    };
    client.emit(Events.InteractionCreate, interaction as never);
    await vi.waitFor(() => expect(respond).toHaveBeenCalledTimes(1), { timeout: 3000 });
    const choices = respond.mock.calls[0]?.[0] as { name: string; value: string }[];
    expect(choices.length).toBeGreaterThan(0);
    for (const choice of choices) {
      expect(choice.name).toBe(choice.value);
      expect(choice.value).toContain('chat');
    }
  });

  it('ignores an autocomplete answer Discord rejects (the interaction expired)', async () => {
    const command = client.stores.get('commands').get('settings') as unknown as {
      autocompleteRun(interaction: unknown): Promise<unknown>;
    };
    const respond = vi.fn(async () => {
      throw new Error('Unknown interaction');
    });
    await expect(
      command.autocompleteRun({
        options: {
          getFocused: () => ({ name: 'name', value: '' }),
          getSubcommandGroup: () => 'honeypot',
        },
        respond,
      }),
    ).resolves.toBeUndefined();
    expect(respond).toHaveBeenCalledOnce();
  });

  it('explains clearing an unset honeypot', async () => {
    const result = await run('honeypot', 'clear', {}, { guild: honeypotGuild() });
    expect(result.text).toContain("The honeypot isn't set.");
  });

  it('needs Manage Server', async () => {
    const result = await run(
      'honeypot',
      'clear',
      {},
      { permissions: PermissionFlagsBits.SendMessages, guild: honeypotGuild() },
    );
    expect(result.text).toContain(settingsNeedsManageServer);
  });

  async function runWithFailingReply(sub: string, options: Record<string, unknown>) {
    const interaction = makeChatInput(client, {
      commandName: 'settings',
      userId: '9',
      subcommand: sub,
      subcommandGroup: 'honeypot',
      options,
      guild: honeypotGuild(),
    });
    (interaction as { member: unknown }).member = {
      roles: { highest: { position: 10 } },
      permissions: new PermissionsBitField(PermissionsBitField.All),
    };
    interaction.reply.mockRejectedValue(new Error('Unknown interaction'));
    client.emit(Events.InteractionCreate, interaction as never);
    await wait(100);
  }

  it('still deletes the old card and logs the move when the reply fails', async () => {
    const log = logAt('config', '60');
    const old = honeypotChannel('69');
    setHoneypot(container.db, '2', '69', 'card-69', 1);
    await runWithFailingReply('set', { channel: honeypotChannel('70') });
    expect(honeypot(container.db, '2').channelId).toBe('70');
    expect(old.messages.delete).toHaveBeenCalledWith('card-69');
    expect(JSON.stringify(log.send.mock.calls)).toContain('Previously <#69>');
  });

  it('still deletes the card and logs the clear when the reply fails', async () => {
    const log = logAt('config', '60');
    const channel = honeypotChannel('70');
    setHoneypot(container.db, '2', '70', 'card-70', 1);
    await runWithFailingReply('clear', {});
    expect(channel.messages.delete).toHaveBeenCalledWith('card-70');
    expect(JSON.stringify(log.send.mock.calls)).toContain('<@9> cleared the honeypot (was <#70>)');
  });

  it('deletes the card on clear only after the honeypot is cleared', async () => {
    const channel = honeypotChannel('70');
    setHoneypot(container.db, '2', '70', 'card-70', 1);
    let channelAtDelete: string | undefined = 'unset-marker';
    channel.messages.delete.mockImplementation(async () => {
      channelAtDelete = honeypot(container.db, '2').channelId;
      return undefined;
    });
    await run('honeypot', 'clear', {}, { guild: honeypotGuild() });
    await wait(50);
    expect(channel.messages.delete).toHaveBeenCalled();
    expect(channelAtDelete).toBeUndefined();
  });

  it('shows the honeypot with its kicks and problems', async () => {
    const unset = await run(
      undefined,
      'show',
      { section: 'protection' },
      { guild: honeypotGuild() },
    );
    expect(unset.text).toContain('**Honeypot:** not set');

    setHoneypot(container.db, '2', '70', 'card-70', 1);
    for (let i = 0; i < 3; i++) incrementKicks(container.db, '2', 2);
    const cache = new Map<string, unknown>([['70', fakeChannel('70')]]);
    const ok = await run(
      undefined,
      'show',
      { section: 'protection' },
      { guild: honeypotGuild(undefined, cache) },
    );
    expect(ok.text).toContain('**Honeypot:** <#70> · 3 kicks');
    expect(ok.text).not.toContain('⚠️');

    const noBan = await run(
      undefined,
      'show',
      { section: 'protection' },
      { guild: honeypotGuild(PermissionFlagsBits.ManageRoles, cache) },
    );
    expect(noBan.text).toContain('⚠️ I need the Ban Members permission.');

    const gone = await run(
      undefined,
      'show',
      { section: 'protection' },
      { guild: honeypotGuild() },
    );
    expect(gone.text).toContain('⚠️ channel no longer exists');
  });

  it.each([
    [1, '**Honeypot:** <#70> · 1 kick'],
    [1234, '**Honeypot:** <#70> · 1,234 kicks'],
  ])('formats a kick count of %i in show', async (kicks, line) => {
    setHoneypot(container.db, '2', '70', 'card-70', 1);
    for (let i = 0; i < kicks; i++) incrementKicks(container.db, '2', 2);
    const cache = new Map<string, unknown>([['70', fakeChannel('70')]]);
    const shown = await run(
      undefined,
      'show',
      { section: 'protection' },
      { guild: honeypotGuild(undefined, cache) },
    );
    expect(shown.text).toContain(line);
    expect(shown.text).not.toContain('1 kicks');
  });
});

describe('/settings alwaysrole', () => {
  let world: ReturnType<typeof commandGuild>;
  let log: ReturnType<typeof fakeChannel>;
  let mod: typeof log;
  const wait = () => new Promise((resolve) => setTimeout(resolve, 50));
  const both = PermissionFlagsBits.ManageGuild | PermissionFlagsBits.ManageRoles;

  beforeEach(() => {
    world = commandGuild('2');
    log = logAt('config', '60');
    mod = logAt('mod', '61');
    world.join('9', { permissions: both });
  });

  async function alwaysRole(sub: 'add' | 'remove', roleId = '10', permissions?: bigint) {
    const interaction = makeChatInput(client, {
      commandName: 'settings',
      userId: '9',
      subcommand: sub,
      subcommandGroup: 'alwaysrole',
      options: { role: world.roles.get(roleId) },
      guild: world.guild,
      permissions,
    });
    client.emit(Events.InteractionCreate, interaction as never);
    await wait();
    const calls = [...interaction.reply.mock.calls, ...interaction.editReply.mock.calls];
    return { text: JSON.stringify(calls), interaction };
  }

  it('stores the role, logs it and applies it to current members', async () => {
    const { text, interaction } = await alwaysRole('add');
    expect(interaction.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
    expect(text).toContain('<@&10> is now an always-role.');
    expect(text).toContain('Adding it to current members now.');
    expect(alwaysRoleIds(container.db, '2')).toEqual(['10']);
    await whenRunsIdle('2');
    await wait();
    expect(world.target.roles.add.mock.calls).toEqual([['10', 'always-role']]);
    expect(JSON.stringify(log.send.mock.calls)).toContain('<@9> added <@&10> as an always-role');
    expect(JSON.stringify(log.send.mock.calls)).not.toContain('Always-role pass finished');
    expect(JSON.stringify(mod.send.mock.calls)).toContain('Always-role pass finished');
    expect(JSON.stringify(mod.send.mock.calls)).not.toContain('Always-role added');
  });

  it('says the pass is queued behind a running one', async () => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    world.target.roles.add.mockImplementationOnce(() => gate);
    await alwaysRole('add');
    world.roles.set('12', { ...world.roles.get('10'), id: '12' } as never);
    const { text } = await alwaysRole('add', '12');
    expect(text).toContain('queued');
    release();
    await whenRunsIdle('2');
  });

  it.each([
    ['without Manage Server', '10', 0n, 6, settingsNeedsManageServer],
    ['a moderator role', '11', undefined, 6, 'That role has moderator permissions'],
    ['a role above the caller', '10', undefined, 2, 'at or above your highest role'],
  ])('refuses %s and stores nothing', async (_name, roleId, permissions, highest, message) => {
    world.join('9', { highest, permissions: both });
    const { text } = await alwaysRole('add', roleId, permissions);
    expect(text).toContain(message);
    expect(alwaysRoleIds(container.db, '2')).toEqual([]);
    expect(log.send).not.toHaveBeenCalled();
  });

  it('also needs guild-wide Manage Roles to add', async () => {
    world.join('9', { permissions: PermissionFlagsBits.ManageGuild });
    const { text } = await alwaysRole('add');
    expect(text).toContain('You need the Manage Roles permission');
    expect(alwaysRoleIds(container.db, '2')).toEqual([]);
  });

  it('handles an existing role and a full list', async () => {
    addAlwaysRole(container.db, '2', '10', 1);
    expect((await alwaysRole('add')).text).toContain('<@&10> is already an always-role.');
    for (let i = 0; i < 9; i++) addAlwaysRole(container.db, '2', `r${i}`, i);
    world.roles.set('12', { ...world.roles.get('10'), id: '12' } as never);
    expect((await alwaysRole('add', '12')).text).toContain('at most 10 always-roles');
    expect(log.send).not.toHaveBeenCalled();
  });

  it.each(['add', 'remove'] as const)(
    'needs guild-wide Manage Server to %s, whatever the interaction says',
    async (sub) => {
      if (sub === 'remove') addAlwaysRole(container.db, '2', '10', 1);
      world.join('9', { permissions: PermissionFlagsBits.ManageRoles });
      const { text } = await alwaysRole(sub);
      expect(text).toContain(settingsNeedsManageServer);
      expect(alwaysRoleIds(container.db, '2')).toEqual(sub === 'remove' ? ['10'] : []);
      expect(log.send).not.toHaveBeenCalled();
    },
  );

  it('removes the role and logs it without needing Manage Roles', async () => {
    addAlwaysRole(container.db, '2', '10', 1);
    world.join('9', { permissions: PermissionFlagsBits.ManageGuild });
    const { text } = await alwaysRole('remove');
    expect(text).toContain('<@&10> is no longer an always-role. Members keep the role.');
    expect(alwaysRoleIds(container.db, '2')).toEqual([]);
    expect(JSON.stringify(log.send.mock.calls)).toContain('<@9> removed <@&10> as an always-role');
    expect(mod.send).not.toHaveBeenCalled();
    expect((await alwaysRole('remove')).text).toContain("<@&10> isn't an always-role.");
  });

  it('lists always-roles with their problems in show', async () => {
    const empty = await run(undefined, 'show', { section: 'members' }, { guild: world.guild });
    expect(empty.text).toContain('**Always-roles:** none');

    addAlwaysRole(container.db, '2', '10', 1);
    addAlwaysRole(container.db, '2', '11', 2);
    addAlwaysRole(container.db, '2', '7', 3);
    const shown = await run(undefined, 'show', { section: 'members' }, { guild: world.guild });
    expect(shown.text).toContain(
      '**Always-roles:** <@&10>, <@&11> ⚠️ That role has moderator permissions, <@&7> ⚠️ role no longer exists',
    );
  });
});

describe('/settings moderation dm', () => {
  it('changes the DM defaults, logs the change once and refuses a no-op', async () => {
    const config = logAt('config', '50');
    expect(moderationDmDefaults(container.db, '2')).toEqual({ notify: true, includeReason: true });
    const off = await run('moderation', 'dm', { 'include-reason': false });
    expect(off.text).toContain('now **on, without the reason**');
    expect(off.flags & MessageFlags.Ephemeral).toBe(MessageFlags.Ephemeral);
    expect(moderationDmDefaults(container.db, '2')).toEqual({
      notify: true,
      includeReason: false,
    });
    expect(config.send).toHaveBeenCalledOnce();
    expect(JSON.stringify(config.send.mock.calls[0])).toContain(
      'from **on, with the reason** to **on, without the reason**',
    );
    expect((await run('moderation', 'dm', { 'include-reason': false })).text).toContain(
      'already **on, without the reason**',
    );
    expect((await run('moderation', 'dm')).text).toContain('Set `notify` or `include-reason`');
    expect((await run('moderation', 'dm', { notify: false })).text).toContain('now **off**');
    expect(config.send).toHaveBeenCalledTimes(2);
  });

  it('needs Manage Server', async () => {
    const reply = await run('moderation', 'dm', { notify: false }, { permissions: 0n });
    expect(reply.text).toContain('Manage Server');
    expect(moderationDmDefaults(container.db, '2').notify).toBe(true);
  });
});

describe('/settings escalation', () => {
  it('adds, replaces and removes rules, logging each change once to config', async () => {
    const config = logAt('config', '50');
    const added = await run('escalation', 'add', {
      warnings: 3,
      action: 'timeout',
      duration: '1d',
    });
    expect(added.text).toContain(
      'At **3 active warnings**, a new warning now means **timeout for 1 day**',
    );
    expect(added.flags & MessageFlags.Ephemeral).toBe(MessageFlags.Ephemeral);
    expect(escalationRules(container.db, '2')).toEqual([
      { warnings: 3, action: 'timeout', durationMs: 86_400_000 },
    ]);
    const replaced = await run('escalation', 'add', { warnings: 3, action: 'kick' });
    expect(replaced.text).toContain('instead of **timeout for 1 day**');
    expect((await run('escalation', 'add', { warnings: 3, action: 'kick' })).text).toContain(
      'already',
    );
    await run('escalation', 'add', { warnings: 5, action: 'ban', duration: '7d' });
    expect(config.send).toHaveBeenCalledTimes(3);
    const logged = JSON.stringify(config.send.mock.calls);
    expect(logged).toContain('3 warnings: timeout for 1 day');
    expect(logged).toContain('instead of **timeout for 1 day**');
    expect(logged).toContain('5 warnings: ban for 1 week');

    const removed = await run('escalation', 'remove', { warnings: 3 });
    expect(removed.text).toContain('Removed the rule for **3 warnings: kick**');
    expect((await run('escalation', 'remove', { warnings: 3 })).text).toContain(
      'There is no rule at 3 warnings.',
    );
    expect(config.send).toHaveBeenCalledTimes(4);
    expect(JSON.stringify(config.send.mock.calls[3])).toContain('3 warnings: kick');
    expect(escalationRules(container.db, '2')).toHaveLength(1);
  });

  it('refuses bad input and a full rule list without changing anything', async () => {
    expect((await run('escalation', 'add', { warnings: 3, action: 'timeout' })).text).toContain(
      'A timeout needs a duration.',
    );
    expect(
      (await run('escalation', 'add', { warnings: 3, action: 'kick', duration: '1d' })).text,
    ).toContain('A kick takes no duration.');
    for (let warnings = 2; warnings < 2 + escalationLimits.maxRules; warnings++) {
      setEscalationRule(container.db, '2', { warnings, action: 'kick', durationMs: null }, 1);
    }
    expect((await run('escalation', 'add', { warnings: 20, action: 'kick' })).text).toContain(
      `up to ${escalationLimits.maxRules} rules`,
    );
    expect(escalationRules(container.db, '2')).toHaveLength(escalationLimits.maxRules);
  });

  it('needs Manage Server', async () => {
    const reply = await run(
      'escalation',
      'add',
      { warnings: 3, action: 'kick' },
      { permissions: 0n },
    );
    expect(reply.text).toContain('Manage Server');
    expect(escalationRules(container.db, '2')).toEqual([]);
  });

  it('shows the rules in the Moderation section and an on or off line on the overview', async () => {
    expect((await run(undefined, 'show')).text).toContain('**Warning escalation:** off');
    setEscalationRule(container.db, '2', { warnings: 3, action: 'kick', durationMs: null }, 1);
    setEscalationRule(container.db, '2', { warnings: 5, action: 'ban', durationMs: null }, 1);
    expect((await run(undefined, 'show')).text).toContain('**Warning escalation:** 2 rules');
    const section = await run(undefined, 'show', { section: 'moderation' });
    expect(section.text).toContain('3 warnings: kick');
    expect(section.text).toContain('5 warnings: permanent ban');
  });
});

describe('/settings show section menu', () => {
  function pick(
    values: string[],
    { customId = 'st:section', permissions = PermissionsBitField.All } = {},
  ) {
    return Object.assign(makeSelect(client, { customId, userId: '9', values }), {
      memberPermissions: new PermissionsBitField(permissions),
      guild: {
        id: '2',
        available: true,
        channels: { cache: new Map() },
        roles: { cache: new Map() },
        members: { me: makeMe(), cache: new Map() },
      },
    });
  }

  async function settle(interaction: ReturnType<typeof pick>) {
    client.emit(Events.InteractionCreate, interaction as never);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }

  it('opens the chosen section in place, from the overview menu', async () => {
    const overview = await run(undefined, 'show');
    expect(overview.text).toContain('"custom_id":"st:section"');
    expect(overview.text).toContain('### Features');
    setLogChannel(container.db, '2', 'mod', '50', 1);
    const interaction = pick(['logs']);
    await settle(interaction);
    const [update] = interaction.update.mock.calls[0] as unknown as [
      { components: { toJSON(): unknown }[] },
    ];
    const text = JSON.stringify(update.components[0]?.toJSON());
    expect(text).toContain('## Settings · Logs');
    expect(text).toContain('**Mod log:** <#50>');
  });

  it('checks Manage Server again on every press', async () => {
    const interaction = pick(['logs'], { permissions: 0n });
    await settle(interaction);
    expect(interaction.update).not.toHaveBeenCalled();
    expect(JSON.stringify(interaction.reply.mock.calls[0])).toContain('Manage Server');
  });

  it('ignores other menus and unknown sections', async () => {
    for (const interaction of [pick(['nope']), pick(['logs'], { customId: 'st:sectionx' })]) {
      await settle(interaction);
      expect(interaction.update).not.toHaveBeenCalled();
      expect(interaction.reply).not.toHaveBeenCalled();
    }
  });
});

describe('/settings show names only real commands', () => {
  /** Every subcommand and `group sub` path a command registers. */
  function registeredPaths(name: string) {
    const builder = new SlashCommandBuilder();
    client.stores
      .get('commands')
      .get(name)
      ?.registerApplicationCommands?.({
        registerChatInputCommand: (build: (b: SlashCommandBuilder) => unknown) => build(builder),
      } as never);
    const registered = new Set<string>();
    for (const option of builder.toJSON().options ?? []) {
      registered.add(option.name);
      for (const sub of 'options' in option ? (option.options ?? []) : []) {
        registered.add(`${option.name} ${sub.name}`);
      }
    }
    return registered;
  }

  it('registers every `/settings group sub` the overview and sections mention', () => {
    const registered = registeredPaths('settings');
    const view: SettingsView = {
      autoRoles: { member: [{ roleId: '1', problem: 'x' }], bot: [{ roleId: '2' }] },
      alwaysRoles: [{ roleId: '3', problem: 'x' }],
      rolePanels: [{ title: 'x', channelId: '18', mode: 'any', roles: 1, problem: 'x' }],
      logs: { mod: { channelId: '4', problem: 'x' }, config: { channelId: '4' }, economy: {} },
      messageLogsMode: 'content',
      joinLogs: true,
      gameChannels: [],
      aiChat: {
        enabled: true,
        channels: ['1'],
        channelContext: false,
        serverInfo: false,
        promptLength: 0,
        available: false,
      },
      honeypot: { channelId: '5', kicks: 1, rotation: 'off', problem: 'x' },
      gate: {
        channelId: '9',
        roleId: '10',
        minAgeDays: 3,
        ageAction: 'kick',
        problem: 'x',
        kickProblem: 'x',
      },
      jackpotRole: { roleId: '6', problem: 'x' },
      shopRoles: [],
      prefix: { custom: '!', default: '?' },
      antinuke: {
        settings: { enabled: true, threshold: 5, windowSeconds: 60, mode: 'quarantine' },
        problems: ['x'],
        trusted: 1,
        quarantined: 1,
      },
      hallOfFame: { channelId: '7', threshold: 3, allowed: ['8'], problem: 'x' },
      giveaways: {
        managerRoleId: '15',
        managerProblem: 'x',
        pingRoleId: '16',
        pingProblem: 'x',
        dmWinners: true,
        loyalty: true,
        blockedUsers: 1,
        blockedRoleIds: ['17'],
      },
      moderation: {
        dm: { notify: true, includeReason: true },
        coverage: { checked: 2, passing: 0, whyNone: 'x' },
        missingPermissions: [{ name: 'Ban Members', blocks: 'x', kind: 'action' }],
        timedBans: 1,
        appeals: { channelId: '9', open: 1, problem: 'x', pingRoleId: '11', pingProblem: 'x' },
        escalation: [{ warnings: 3, action: 'kick', durationMs: null }],
      },
      tickets: {
        panels: [
          {
            title: 'x',
            channelId: '12',
            style: 'buttons',
            types: [{ label: 'x', mode: 'thread', staffRoleIds: ['13'], questions: 1 }],
          },
        ],
        transcriptChannelId: '14',
        maxOpen: 1,
        autoCloseHours: 24,
        open: 1,
        problems: ['x'],
      },
    };
    const texts = [
      settingsOverviewText(view),
      settingsOverviewText({ ...view, logs: { mod: {}, config: {}, economy: {} } }),
      ...settingsSections.map(({ id }) => settingsSectionText(view, id)),
    ];
    const named = new Set<string>();
    for (const text of texts) {
      for (const [, path] of text.matchAll(/`\/settings ([a-z-]+(?: [a-z-]+)?)/g)) {
        named.add(path as string);
      }
      // "`/settings x add` or `remove`" names a sibling.
      for (const [, group, sibling] of text.matchAll(
        /`\/settings ([a-z-]+) [a-z-]+` or `([a-z-]+)`/g,
      )) {
        named.add(`${group} ${sibling}`);
      }
    }
    expect(named.size).toBeGreaterThan(10);
    for (const path of named) expect(registered, path).toContain(path);
    // The Tickets section names `/tickets` commands instead.
    const tickets = registeredPaths('tickets');
    const ticketPaths = new Set<string>();
    for (const text of texts) {
      for (const [, path] of text.matchAll(/`\/tickets ([a-z-]+(?: [a-z-]+)?)`/g)) {
        ticketPaths.add(path as string);
      }
    }
    expect(ticketPaths.size).toBeGreaterThan(5);
    for (const path of ticketPaths) expect(tickets, path).toContain(path);
    const rolePanels = registeredPaths('rolepanels');
    const rolePanelPaths = texts.flatMap((text) =>
      [...text.matchAll(/`\/rolepanels ([a-z]+ [a-z]+)`/g)].map(([, path]) => path as string),
    );
    expect(rolePanelPaths.length).toBeGreaterThan(0);
    for (const path of rolePanelPaths) expect(rolePanels, path).toContain(path);
  });
});
