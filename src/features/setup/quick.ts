import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelSelectMenuBuilder,
  ChannelType,
  type ContainerBuilder,
  type Guild,
  type MessageActionRowComponentBuilder,
  OverwriteType,
  PermissionFlagsBits,
  SeparatorBuilder,
  StringSelectMenuBuilder,
  type TextChannel,
  TextDisplayBuilder,
} from 'discord.js';
import {
  addAiChatChannel,
  aiChatChannels,
  setAiChatEnabled,
  setAiChatServerInfo,
} from '../ai-chat/store.js';
import { logKinds } from '../logs/config.js';
import { logConfig } from '../logs/index.js';
import type { SettingsView } from '../settings/cards.js';
import {
  authorizedGuild,
  type LogSettingsResult,
  type SettingsWriteContext,
  updateJoinLogs,
  updateLogDestination,
  updateMessageLogging,
} from '../settings/log-settings.js';
import { logChannelId } from '../settings/store.js';
import { buildSettingsView } from '../settings/view.js';
import { accents, card } from '../ui/index.js';
import { appealsChannelTypes, setupChannelChoice } from './apply.js';
import {
  encodeSetupId,
  type QuickDraft,
  type QuickFeature,
  type QuickPreset,
  quickFeatures,
  quickPresets,
  type SetupOrigin,
} from './custom-ids.js';
import { type BotStanding, standingHasProblem } from './preflight.js';

/**
 * The quick setup page: tick what to turn on, press one button. It only ever turns things on, and
 * lists only what is still off, so opening it on a configured server cannot undo anything.
 */

export const quickChannelTypes = appealsChannelTypes;
export const createdLogChannelName = 'tincazz-logs';

const featureText = {
  ai: {
    label: 'AI chat',
    emoji: '✨',
    description: 'Answers when someone @-mentions me. Questions go to an AI provider',
  },
  lookups: {
    label: 'AI server lookups',
    emoji: '🔎',
    description: 'Lets AI chat send members, roles, channels and stats to its provider',
  },
  logs: {
    label: 'Staff logs',
    emoji: '📋',
    description: 'Mod, config and economy logs in one private channel',
  },
  joins: {
    label: 'Join and leave log',
    emoji: '👋',
    description: 'Who joins and leaves, in the mod log',
  },
  deleted: {
    label: 'Deleted message log',
    emoji: '🗑️',
    description: 'Who deleted what and where, without the text, in the mod log',
  },
} satisfies Record<QuickFeature, { label: string; emoji: string; description: string }>;

const recommended: QuickFeature[] = ['ai', 'logs', 'joins', 'deleted'];

const presets = {
  friends: {
    label: 'Friends',
    emoji: '🎮',
    description: 'A small server for people who know each other',
    picks: ['ai'],
    next: '`/settings halloffame set` shows off the best messages, and `/help` lists the games.',
  },
  community: {
    label: 'Community or gaming',
    emoji: '🌍',
    description: 'A public server where strangers join',
    picks: recommended,
    next: '`/rolepanels panel create` lets members pick roles, and `/settings gate set` adds a Verify button for new members.',
  },
  creator: {
    label: 'Creator or fan server',
    emoji: '🎬',
    description: 'A server around a channel, stream or artist',
    picks: recommended,
    next: '`/giveaway create` runs a giveaway, and `/settings halloffame set` shows off the best messages.',
  },
  support: {
    label: 'Support or business',
    emoji: '🎫',
    description: 'A server where people come for help',
    picks: recommended,
    next: '`/tickets setup` opens private tickets with your staff, and `/settings appeals set` takes ban appeals.',
  },
} satisfies Record<
  QuickPreset,
  { label: string; emoji: string; description: string; picks: QuickFeature[]; next: string }
>;

/** The "What is this server for?" menu, on the welcome and on this page. */
export const presetSelect = (customId: string, chosen?: QuickPreset) =>
  new StringSelectMenuBuilder()
    .setCustomId(customId)
    .setPlaceholder('What is this server for?')
    .addOptions(
      quickPresets.map((value) => {
        const { label, emoji, description } = presets[value];
        return { value, label, emoji, description, default: value === chosen };
      }),
    );

/** The suggested choices for a kind of server. */
export const presetDraft = (preset: QuickPreset): QuickDraft => ({
  preset,
  features: presets[preset].picks,
});

/** What is still off, and possible with this bot's configuration. */
function offered(view: SettingsView): QuickFeature[] {
  const off: Record<QuickFeature, boolean> = {
    ai: view.aiChat.available && !view.aiChat.enabled,
    lookups: view.aiChat.available && !view.aiChat.serverInfo,
    logs: logKinds.some((kind) => !view.logs[kind].channelId),
    joins: !view.joinLogs,
    deleted: view.messageLogsMode === 'off',
  };
  return quickFeatures.filter((feature) => off[feature]);
}

/** The picks that can be turned on, with what they need: a mod log, or AI chat itself. */
function settled(view: SettingsView, picks: readonly QuickFeature[]): QuickFeature[] {
  const wanted = new Set(picks);
  if (wanted.has('lookups')) wanted.add('ai');
  if ((wanted.has('joins') || wanted.has('deleted')) && !view.logs.mod.channelId) {
    wanted.add('logs');
  }
  return offered(view).filter((feature) => wanted.has(feature));
}

/** Where routes without a channel go when none is chosen: beside the ones that have one. */
const currentLogChannel = (view: SettingsView) =>
  logKinds.map((kind) => view.logs[kind].channelId).find((id) => id !== undefined);

/** The untouched page ticks the recommended set, but only on a server with nothing set up. */
function startingDraft(view: SettingsView): QuickDraft {
  const untouched =
    !view.aiChat.enabled &&
    !currentLogChannel(view) &&
    !view.joinLogs &&
    view.messageLogsMode === 'off';
  return { features: untouched ? recommended : [] };
}

const row = (component: MessageActionRowComponentBuilder) =>
  new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(component);

export function quickCard(
  view: SettingsView,
  guild: Guild,
  origin: SetupOrigin,
  standing: BotStanding,
  chosen: QuickDraft | undefined,
  notice?: LogSettingsResult,
): ContainerBuilder {
  const start = chosen ?? startingDraft(view);
  const features = settled(view, start.features);
  const draft: QuickDraft = { ...start, features };
  const options = offered(view);
  const body = card(
    notice ? (notice.ok ? accents.win : accents.error) : accents.brand,
    [
      '## 👋 Quick setup',
      options.length > 0
        ? 'Tick what you want, then press **Turn on**. Nothing changes until you do, and `/settings` can change any of it later.'
        : 'Everything on this page is already on. **More options** has the rest.',
    ].join('\n'),
  );
  if (notice) {
    const next =
      notice.ok && draft.preset ? `\n**Next, if you like:** ${presets[draft.preset].next}` : '';
    body
      .addSeparatorComponents(new SeparatorBuilder())
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(`${notice.text}${next}`));
  }
  body.addSeparatorComponents(new SeparatorBuilder());
  let blocked = features.length === 0;
  if (options.length > 0) {
    body.addActionRowComponents(
      row(presetSelect(encodeSetupId(origin, { kind: 'qkUse', draft }), draft.preset)),
      row(
        new StringSelectMenuBuilder()
          .setCustomId(encodeSetupId(origin, { kind: 'qkPick', draft }))
          .setPlaceholder('Choose what to turn on')
          .setMinValues(0)
          .setMaxValues(options.length)
          .addOptions(
            options.map((value) => ({
              ...featureText[value],
              value,
              default: features.includes(value),
            })),
          ),
      ),
    );
    const lines: string[] = [];
    if (features.includes('logs')) {
      const current = currentLogChannel(view);
      const select = new ChannelSelectMenuBuilder()
        .setCustomId(encodeSetupId(origin, { kind: 'qkLog', draft }))
        .setPlaceholder(
          current ? 'Log channel: the one already used' : 'Log channel: make one for me',
        )
        .setMinValues(0)
        .setMaxValues(1)
        .setChannelTypes(...quickChannelTypes);
      if (draft.logChannelId && guild.channels.cache.has(draft.logChannelId)) {
        select.setDefaultChannels(draft.logChannelId);
      }
      body.addActionRowComponents(row(select));
      if (draft.logChannelId) {
        lines.push(`📋 Logs go to <#${draft.logChannelId}>. Keep it staff-only.`);
      } else if (current) {
        lines.push(`📋 The logs not set yet go to <#${current}>, like the others.`);
      } else if (standing.permissions?.has(PermissionFlagsBits.ManageChannels)) {
        lines.push(
          `📋 I'll create a private **#${createdLogChannelName}** that you, administrators and roles with Manage Server can see, or choose a channel above.`,
        );
      } else {
        blocked = true;
        lines.push(
          '⚠️ Choose a staff-only log channel above: I need **Manage Channels** to create one.',
        );
      }
    }
    // A server that listed channels before keeps its list.
    if (features.includes('ai') && view.aiChat.channels.length === 0) {
      const select = new ChannelSelectMenuBuilder()
        .setCustomId(encodeSetupId(origin, { kind: 'qkAi', draft }))
        .setPlaceholder('AI chat answers in: every channel')
        .setMinValues(0)
        .setMaxValues(1)
        .setChannelTypes(...quickChannelTypes);
      if (draft.aiChannelId && guild.channels.cache.has(draft.aiChannelId)) {
        select.setDefaultChannels(draft.aiChannelId);
      }
      body.addActionRowComponents(row(select));
      lines.push(
        `✨ AI chat answers in ${draft.aiChannelId ? `<#${draft.aiChannelId}> only` : 'every channel'}.`,
      );
    }
    if (lines.length > 0) {
      body.addTextDisplayComponents(new TextDisplayBuilder().setContent(lines.join('\n')));
    }
  }
  if (standingHasProblem(standing)) {
    body.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        "-# ⚠️ My role is missing permissions or sits too low, so some features can't fully work. **More options** shows which.",
      ),
    );
  }
  const buttons = new ActionRowBuilder<ButtonBuilder>();
  if (options.length > 0) {
    buttons.addComponents(
      new ButtonBuilder()
        .setCustomId(encodeSetupId(origin, { kind: 'qkGo', draft }))
        .setLabel(features.length > 0 ? `Turn on ${features.length}` : 'Turn on')
        .setEmoji('🚀')
        .setStyle(ButtonStyle.Success)
        .setDisabled(blocked),
    );
  }
  return body.addActionRowComponents(
    buttons.addComponents(
      new ButtonBuilder()
        .setCustomId(encodeSetupId(origin, { kind: 'page', page: 'logs' }))
        .setLabel('More options')
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId(encodeSetupId(origin, { kind: 'page', page: 'done' }))
        .setLabel('Finish')
        .setStyle(ButtonStyle.Secondary),
    ),
  );
}

/** A log channel only the bot, the person setting up and roles with Manage Server can see. */
async function createLogChannel(guild: Guild, actorId: string): Promise<TextChannel | string> {
  const me = guild.members.me;
  if (!me?.permissions.has(PermissionFlagsBits.ManageChannels)) {
    return 'I need **Manage Channels** to create a log channel. Choose one instead.';
  }
  // Discord refuses an overwrite granting something the bot itself lacks.
  const own = [
    PermissionFlagsBits.ViewChannel,
    PermissionFlagsBits.SendMessages,
    PermissionFlagsBits.EmbedLinks,
    PermissionFlagsBits.AttachFiles,
    PermissionFlagsBits.ReadMessageHistory,
  ].filter((bit) => me.permissions.has(bit));
  const read = own.filter(
    (bit) =>
      bit === PermissionFlagsBits.ViewChannel || bit === PermissionFlagsBits.ReadMessageHistory,
  );
  const staff = [...guild.roles.cache.values()].filter(
    (role) =>
      role.id !== guild.id &&
      !role.managed &&
      role.permissions.has(PermissionFlagsBits.ManageGuild, false),
  );
  try {
    return await guild.channels.create({
      name: createdLogChannelName,
      type: ChannelType.GuildText,
      topic: 'Tincazz logs. Keep this channel staff-only.',
      reason: 'Created by /setup',
      permissionOverwrites: [
        {
          id: guild.id,
          type: OverwriteType.Role,
          deny: [PermissionFlagsBits.ViewChannel],
        },
        { id: me.id, type: OverwriteType.Member, allow: own },
        { id: actorId, type: OverwriteType.Member, allow: read },
        ...staff.map(({ id }) => ({ id, type: OverwriteType.Role as const, allow: read })),
      ],
    });
  } catch {
    return "I couldn't create a log channel. Choose one instead.";
  }
}

/**
 * Gives every log without a channel one: the chosen channel, the one in use, or a new one. `set` is
 * what was set before a failure, in `failure`.
 */
async function turnOnLogs(
  context: SettingsWriteContext,
  guild: Guild,
  view: SettingsView,
  chosenId: string | undefined,
  warn: (message: string) => void,
): Promise<{ set?: string; failure?: Extract<LogSettingsResult, { ok: false }> }> {
  const unset = logKinds.filter((kind) => !view.logs[kind].channelId);
  let channelId = chosenId ?? currentLogChannel(view);
  let created: TextChannel | undefined;
  if (!channelId) {
    const made = await createLogChannel(guild, context.actorId);
    if (typeof made === 'string') return { failure: { ok: false, text: made } };
    created = made;
    channelId = made.id;
  }
  const routes = unset.length === logKinds.length ? (['all'] as const) : unset;
  const set: string[] = [];
  for (const route of routes) {
    const result = await updateLogDestination(context, route, channelId, warn);
    if (!result.ok) {
      // Only a server with no logs gets a new channel, so `all` failed and nothing points at it.
      await created?.delete('Setup did not finish').catch(() => undefined);
      return {
        ...(set.length > 0 ? { set: `The ${set.join(' and ')} log goes to <#${channelId}>` } : {}),
        // Its text says nothing changed, which is true of this log only.
        failure: route === 'all' ? result : { ...result, text: `The ${route} log: ${result.text}` },
      };
    }
    set.push(route);
  }
  return { set: `Staff logs go to <#${channelId}>` };
}

/** The Turn on button. Each change runs the checks and config log line of its own command. */
export async function applyQuickSetup(
  context: SettingsWriteContext,
  draft: QuickDraft,
  warn: (message: string) => void,
): Promise<LogSettingsResult> {
  const guild = await authorizedGuild(context);
  if (typeof guild === 'string') return { ok: false, text: guild, unauthorized: true };
  const { db, actorId } = context;
  const guildId = guild.id;
  const view = buildSettingsView(db, guild, guildId, { includeCoverage: false });
  const picks = new Set(settled(view, draft.features));
  if (picks.size === 0) return { ok: false, text: 'Those are already on. Nothing changed.' };
  const done: string[] = [];
  const failed: string[] = [];
  const report = (): LogSettingsResult => ({
    ok: failed.length === 0,
    text: [
      ...(done.length > 0
        ? [
            failed.length === 0 ? "### You're set" : '### Turned on',
            ...done.map((line) => (line.startsWith('⚠️') ? line : `🟢 ${line}`)),
          ]
        : []),
      ...failed.map((line) => `⚠️ ${line}`),
    ].join('\n'),
  });
  // A failed permission check says nothing changed, which is untrue once something has. The card
  // then keeps its button: pressing it checks the permission again.
  const stopped = (refusal: LogSettingsResult): LogSettingsResult => {
    if (done.length === 0 && failed.length === 0) return refusal;
    failed.push(
      "I couldn't confirm your Manage Server permission again, so I stopped there. Press **Turn on** to try the rest.",
    );
    return report();
  };

  if (picks.has('logs')) {
    const { set, failure } = await turnOnLogs(context, guild, view, draft.logChannelId, warn);
    if (set) done.push(set);
    if (failure?.unauthorized) return stopped(failure);
    if (failure) failed.push(failure.text);
  }
  // Both post in the mod log: without one they would be on and silent.
  const modLog = logChannelId(db, guildId, 'mod') !== undefined;
  for (const [feature, turnOn] of [
    ['joins', () => updateJoinLogs(context, true)],
    ['deleted', () => updateMessageLogging(context, 'metadata')],
  ] as const) {
    if (!picks.has(feature)) continue;
    const { label } = featureText[feature];
    if (!modLog) {
      failed.push(`${label}: needs the staff logs first.`);
      continue;
    }
    const result = await turnOn();
    if (!result.ok && result.unauthorized) return stopped(result);
    if (!result.ok) {
      failed.push(result.text);
      continue;
    }
    done.push(label);
    // Why no channel is logged yet, when the mod log's readers rule them all out.
    const warning = result.text.split('\n').find((line) => line.startsWith('⚠️'));
    if (warning) done.push(warning);
  }

  if (picks.has('ai')) {
    const now = Date.now();
    const only = draft.aiChannelId;
    const limit = only !== undefined && aiChatChannels(db, guildId).length === 0;
    if (limit && !setupChannelChoice(guild, only, quickChannelTypes)) {
      // Turning it on anyway would answer in every channel, which was not asked for.
      failed.push('AI chat: that channel no longer exists. Choose another.');
      picks.delete('lookups');
    } else {
      if (limit && addAiChatChannel(db, guildId, only, now) === 'added') {
        void logConfig(guildId, { type: 'ai_chat_channel_added', actorId, channelId: only }, now);
      }
      if (!setAiChatEnabled(db, guildId, true, now)) {
        void logConfig(guildId, { type: 'ai_chat_toggled', actorId, enabled: true }, now);
      }
      const listed = aiChatChannels(db, guildId);
      done.push(
        `AI chat, in ${listed.length === 0 ? 'every channel' : listed.map((id) => `<#${id}>`).join(', ')}: @-mention me with a question`,
      );
    }
  }
  if (picks.has('lookups')) {
    const now = Date.now();
    if (!setAiChatServerInfo(db, guildId, true, now)) {
      void logConfig(guildId, { type: 'ai_chat_server_info_toggled', actorId, enabled: true }, now);
    }
    done.push(featureText.lookups.label);
  }
  return report();
}
