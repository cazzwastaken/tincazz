import { container } from '@sapphire/framework';
import {
  ActionRowBuilder,
  type BaseChannel,
  ButtonBuilder,
  type ButtonInteraction,
  ButtonStyle,
  ChannelType,
  type ChatInputCommandInteraction,
  type Guild,
  type GuildMember,
  type Message,
  MessageFlags,
  PermissionFlagsBits,
} from 'discord.js';
import type { Db } from '../../db/index.js';
import { isQuarantined, quarantinedStaffText } from '../antinuke/store.js';
import { moderationDurationHints, parseModerationDuration } from '../duration/index.js';
import { messageLinkUrl, parseMessageLink } from '../imaging/links.js';
import { addBotText } from '../install/index.js';
import { caseByInteraction } from './cases.js';
import {
  type AuthorizedChannel,
  alreadyRecorded,
  applyChannelAction,
  type ChannelAction,
  channelLimits,
  type ModerationChannel,
  untilProblem,
} from './channel-actions.js';
import type { ChannelCommandAction } from './command-specs.js';
import { encodePurgeId, type PurgeButtonId } from './custom-ids.js';
import type { ModerationOptions } from './options.js';
import { holdPurge, type PendingPurge, peekPurge, takePurge } from './purge-requests.js';

declare module '@sapphire/pieces' {
  interface Container {
    /** IDs of channels with a channel action (purge, slowmode, lock, unlock) running. */
    moderationBusyChannels?: Set<string>;
  }
}

// On the container, like the member locks, so every loaded copy of this module shares it.
const busy = () => {
  container.moderationBusyChannels ??= new Set();
  return container.moderationBusyChannels;
};

function isModerationChannel(channel: BaseChannel | null): channel is ModerationChannel {
  return channel?.type === ChannelType.GuildText || channel?.type === ChannelType.GuildAnnouncement;
}

/** The permission each channel action needs in its channel. */
export const channelAuthority = {
  purge: [PermissionFlagsBits.ManageMessages, 'Manage Messages'],
  slowmode: [PermissionFlagsBits.ManageChannels, 'Manage Channels'],
  lock: [PermissionFlagsBits.ManageRoles, 'Manage Roles'],
  unlock: [PermissionFlagsBits.ManageRoles, 'Manage Roles'],
} as const;

/** The purge staff asked for, by `count` or back to the `until` message, or why it is refused. */
export function purgeAction(
  guildId: string,
  targetId: string,
  { count, until, authorId }: { count?: number; until?: string; authorId?: string },
): ChannelAction | string {
  if (until !== undefined) {
    if (count !== undefined) return 'Choose either a count or a message to stop at, not both.';
    const link = parseMessageLink(until);
    if (!link) return 'Give a message link (Copy Message Link) or ID to stop at.';
    if (link.guildId !== null && link.guildId !== guildId) {
      return 'That message is in another server.';
    }
    if (link.channelId !== null && link.channelId !== targetId) {
      return `That message is in <#${link.channelId}>, not in <#${targetId}>. Name its channel to purge there.`;
    }
    return { type: 'purge', count: channelLimits.maxPurge, untilId: link.messageId, authorId };
  }
  if (
    count === undefined ||
    !Number.isInteger(count) ||
    count < 1 ||
    count > channelLimits.maxPurge
  ) {
    return `Choose a count between 1 and ${channelLimits.maxPurge}, or a message to stop at.`;
  }
  return { type: 'purge', count, authorId };
}

function parseAction(
  options: ModerationOptions,
  type: ChannelCommandAction,
  guildId: string,
  targetId: string,
): ChannelAction | string {
  switch (type) {
    case 'purge':
      return purgeAction(guildId, targetId, {
        count: options.getInteger('count') ?? undefined,
        until: options.getString('until') ?? undefined,
        authorId: options.getUser('author')?.id,
      });
    case 'slowmode': {
      const duration = options.getString('duration');
      const ms = duration === null ? null : parseModerationDuration(duration, 'slowmode');
      if (ms === null) return moderationDurationHints.slowmode;
      return { type, seconds: ms / 1000 };
    }
    case 'lock':
    case 'unlock':
      return { type };
    default:
      return 'Choose purge, slowmode, lock or unlock.';
  }
}

function refreshChannelContext(guild: Guild, actorId: string, originId: string, targetId: string) {
  const origin = guild.channels.fetch(originId, { force: true });
  return Promise.all([
    guild.members.fetch({ user: actorId, force: true }),
    guild.members.fetchMe({ force: true }),
    origin,
    targetId === originId ? origin : guild.channels.fetch(targetId, { force: true }),
    // Permission math uses the cached owner and role data.
    guild.fetch(),
  ]);
}

const pickChannel = 'Pick a text or announcement channel in this server.';

/** What an action needs in the channel it changes, of the staff member and of the bot. */
function targetAuthority(type: ChannelAction['type']) {
  const [permission, label] = channelAuthority[type];
  const required = PermissionFlagsBits.ViewChannel | permission;
  return type === 'purge'
    ? {
        required: required | PermissionFlagsBits.ReadMessageHistory,
        names: `View Channel, Read Message History and ${label}`,
      }
    : { required, names: `View Channel and ${label}` };
}

/** Why the staff member may not act from `origin` on `target` (undefined: not cached). */
function channelActorProblem(
  actor: GuildMember,
  origin: ModerationChannel,
  target: ModerationChannel | undefined,
  type: ChannelAction['type'],
): string | undefined {
  const [permission, label] = channelAuthority[type];
  if (actor.isCommunicationDisabled()) {
    return 'You cannot use moderation actions while timed out.';
  }
  if (
    origin.id !== target?.id &&
    !origin.permissionsFor(actor)?.has(PermissionFlagsBits.ViewChannel | permission)
  ) {
    return `You need View Channel and ${label} where you run the command.`;
  }
  const { required, names } = targetAuthority(type);
  if (target && !target.permissionsFor(actor)?.has(required)) {
    return `You need ${names} in the target channel.`;
  }
  return undefined;
}

/**
 * Why the sender of a prefix channel command is refused, from the cache alone, so ordinary members
 * cannot make the bot ask Discord. What is not cached is left to the action's own fresh check.
 */
export function cachedChannelProblem(
  db: Db,
  guild: Guild,
  message: Pick<Message, 'author' | 'channelId' | 'member'>,
  targetId: string | undefined,
  type: ChannelAction['type'],
): string | undefined {
  if (isQuarantined(db, guild.id, message.author.id)) return quarantinedStaffText(db, guild.id);
  const origin = guild.channels.cache.get(message.channelId);
  if (!guild.available || !message.member || !origin) return undefined;
  if (!isModerationChannel(origin)) return pickChannel;
  const target = targetId ? guild.channels.cache.get(targetId) : origin;
  if (target && !isModerationChannel(target)) return pickChannel;
  return channelActorProblem(message.member, origin, target, type);
}

/** Uses the current cache after the REST refresh, including later gateway updates. */
function checkChannelAction(
  db: Db,
  guild: Guild,
  actorId: string,
  originId: string,
  targetId: string,
  type: ChannelAction['type'],
): ModerationChannel | string {
  if (isQuarantined(db, guild.id, actorId)) return quarantinedStaffText(db, guild.id);
  const actor = guild.members.cache.get(actorId);
  const bot = guild.members.me;
  if (!guild.available || !actor || !bot) return 'I could not verify the channel and permissions.';
  const origin = guild.channels.cache.get(originId) ?? null;
  const target = guild.channels.cache.get(targetId) ?? null;
  if (!isModerationChannel(origin) || !isModerationChannel(target)) {
    return pickChannel;
  }
  if (type === 'slowmode' && target.type !== ChannelType.GuildText) {
    return 'Slowmode is only available in text channels.';
  }

  const problem = channelActorProblem(actor, origin, target, type);
  if (problem) return problem;
  const { required, names } = targetAuthority(type);
  if (!target.permissionsFor(bot)?.has(required) || bot.isCommunicationDisabled()) {
    return `I need ${names} in the target channel.`;
  }
  return target;
}

async function authorizeChannelAction(
  db: Db,
  guild: Guild,
  actorId: string,
  originId: string,
  targetId: string,
  type: ChannelAction['type'],
): Promise<AuthorizedChannel | string> {
  if (isQuarantined(db, guild.id, actorId)) return quarantinedStaffText(db, guild.id);
  try {
    await refreshChannelContext(guild, actorId, originId, targetId);
  } catch {
    return 'I could not verify the channel and permissions.';
  }
  const channel = checkChannelAction(db, guild, actorId, originId, targetId, type);
  if (typeof channel === 'string') return channel;
  return {
    channel,
    problem() {
      const result = checkChannelAction(db, guild, actorId, originId, targetId, type);
      return typeof result === 'string' ? result : undefined;
    },
  };
}

const reasonOf = (options: ModerationOptions) =>
  options.getString('reason')?.trim() || 'No reason provided.';

/** The purge prompt with its buttons, so the moderator confirms before anything is deleted. */
export interface ChannelActionPrompt {
  content: string;
  components: ActionRowBuilder<ButtonBuilder>[];
  allowedMentions: { parse: never[] };
}

function purgePrompt(token: string, request: PendingPurge): ChannelActionPrompt {
  const from = request.authorId ? ` from <@${request.authorId}>` : '';
  const scope = request.untilId
    ? `the messages${from} newer than ${messageLinkUrl(request.guildId, request.targetId, request.untilId)} (the newest ${request.count} at most; that message stays)`
    : `the newest ${request.count} ${request.count === 1 ? 'message' : 'messages'}${from}`;
  const content = [
    `**Purge <#${request.targetId}>?**`,
    `I'll check ${scope} and delete the ones that are not pinned and are under 14 days old, in one request.`,
    `Confirm <t:${Math.ceil(request.expiresAt / 1000)}:R> or nothing is deleted.`,
  ].join('\n');
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(encodePurgeId('confirm', token))
      .setLabel('Delete messages')
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId(encodePurgeId('cancel', token))
      .setLabel('Cancel')
      .setStyle(ButtonStyle.Secondary),
  );
  return { content, components: [row], allowedMentions: { parse: [] } };
}

/** What a channel action needs, whichever way staff asked for it. */
export interface ChannelActionRequest {
  db: Db;
  guild: Guild;
  /** The channel the command ran in: its permissions are checked too. */
  originId: string;
  /** The channel the action applies to. */
  targetId: string;
  /** The staff member who asked for it. */
  actorId: string;
  /** The action to run. */
  action: ChannelAction;
  /** The options of the action, read from the slash options or the prefix line. */
  options: ModerationOptions;
  /** The interaction or message ID: it keys the case, so a repeat never writes twice. */
  commandId: string;
  /** Messages of the command itself that a purge must leave alone (a prefix line). */
  skipIds?: string[];
}

/** What a channel action answers: a purge prompt with its buttons, or what happened. */
export type ChannelActionResult = { prompt: ChannelActionPrompt } | { content: string };

/**
 * Runs a channel action and returns the answer for staff: the prompt for a purge, or what
 * happened.
 */
export async function runChannelAction(
  request: ChannelActionRequest,
): Promise<ChannelActionResult> {
  const { db, guild, originId, targetId, actorId, action, options, commandId, skipIds } = request;
  if (action.type === 'purge') {
    // Nothing is deleted yet: check now so the prompt is not offered in vain, and again at Confirm.
    const target = await authorizeChannelAction(db, guild, actorId, originId, targetId, 'purge');
    if (typeof target === 'string') return { content: target };
    const { untilId } = action;
    const problem = untilId && (await untilProblem(target.channel, untilId));
    if (problem) return { content: problem };
    const pending = {
      guildId: guild.id,
      actorId,
      originId,
      targetId,
      count: action.count,
      untilId,
      authorId: action.authorId,
      skipIds,
      reason: reasonOf(options),
    };
    const expiresAt = holdPurge(commandId, pending, Date.now());
    return { prompt: purgePrompt(commandId, { ...pending, expiresAt }) };
  }

  if (busy().has(targetId)) {
    return { content: 'Another moderation action is in progress in that channel.' };
  }
  busy().add(targetId);
  try {
    return {
      content: await applyChannelAction(
        db,
        action,
        { actorId, interactionId: commandId, reason: reasonOf(options) },
        () => authorizeChannelAction(db, guild, actorId, originId, targetId, action.type),
      ),
    };
  } finally {
    busy().delete(targetId);
  }
}

export async function modChannelCommand(
  interaction: ChatInputCommandInteraction,
  db: Db,
  type: ChannelCommandAction,
) {
  if (!interaction.inCachedGuild() || !isModerationChannel(interaction.channel)) {
    return interaction.reply({
      content: 'Run this command in a server text or announcement channel.',
      flags: MessageFlags.Ephemeral,
    });
  }
  const { channelId: originId, guild } = interaction;
  const targetId = interaction.options.getChannel('channel')?.id ?? originId;
  const action = parseAction(interaction.options, type, guild.id, targetId);
  if (typeof action === 'string') {
    return interaction.reply({ content: action, flags: MessageFlags.Ephemeral });
  }
  const actorId = interaction.user.id;
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const result = await runChannelAction({
    db,
    guild,
    originId,
    targetId,
    actorId,
    action,
    options: interaction.options,
    commandId: interaction.id,
  });
  if ('prompt' in result) return interaction.editReply(result.prompt);
  return interaction.editReply(result.content);
}

export const purgeExpired = 'This purge request expired or was already used. Nothing was deleted.';
export const notYourPurge = 'Only the moderator who ran this purge can confirm or cancel it.';

/**
 * A Confirm or Cancel press on a purge prompt. Only the moderator who ran the command can press
 * it, once, before it expires; their permissions are checked again before anything is deleted.
 * The case is keyed on the command's interaction ID, so a repeated press never deletes twice.
 */
export async function purgeButton(interaction: ButtonInteraction, db: Db, id: PurgeButtonId) {
  const finish = (content: string) => ({ content, components: [], allowedMentions: { parse: [] } });
  if (!interaction.inCachedGuild()) {
    return interaction.reply({ content: addBotText, flags: MessageFlags.Ephemeral });
  }
  const request = peekPurge(id.token);
  if (!request || request.guildId !== interaction.guildId) {
    const recorded = caseByInteraction(db, interaction.guildId, id.token);
    return interaction.update(finish(recorded ? alreadyRecorded(recorded) : purgeExpired));
  }
  if (interaction.user.id !== request.actorId) {
    return interaction.reply({ content: notYourPurge, flags: MessageFlags.Ephemeral });
  }
  if (id.choice === 'cancel') {
    takePurge(id.token);
    return interaction.update(finish('Purge cancelled. Nothing was deleted.'));
  }
  const { targetId } = request;
  const { guild } = interaction;
  if (busy().has(targetId)) {
    return interaction.reply({
      content: 'Another moderation action is in progress in that channel. Try again in a moment.',
      flags: MessageFlags.Ephemeral,
    });
  }
  busy().add(targetId);
  try {
    takePurge(id.token);
    await interaction.deferUpdate();
    const authorize = () =>
      authorizeChannelAction(db, guild, request.actorId, request.originId, targetId, 'purge');
    const action = {
      type: 'purge',
      count: request.count,
      untilId: request.untilId,
      authorId: request.authorId,
      skipIds: request.skipIds,
    } as const;
    return interaction.editReply(
      finish(
        await applyChannelAction(
          db,
          action,
          { actorId: request.actorId, interactionId: id.token, reason: request.reason },
          authorize,
        ),
      ),
    );
  } finally {
    busy().delete(targetId);
  }
}
