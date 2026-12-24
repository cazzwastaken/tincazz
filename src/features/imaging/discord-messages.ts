import {
  ChannelType,
  type GuildBasedChannel,
  type GuildMember,
  type GuildTextBasedChannel,
  type Message,
  PermissionFlagsBits,
} from 'discord.js';
import { type InteractionContext, messageMentionNames, replyData } from './discord-inputs.js';
import { parseMessageLink } from './links.js';
import type { MessageSnapshot } from './message.js';

/** Avatar sizes a snapshot can ask for: 128 px for a screenshot, 512 px for a quote. */
export type SnapshotAvatarSize = 128 | 512;

/**
 * A message as plain data for the screenshot (and the quote): the member's display name, colour
 * and avatar when they are still in the guild (fetched if uncached), else the user's. `viewer` is
 * who runs the command; channels they cannot see stay unnamed. The avatar is always a static PNG.
 */
export async function messageSnapshot(
  message: Message,
  viewer: GuildMember | null,
  options: { avatarSize?: SnapshotAvatarSize } = {},
): Promise<MessageSnapshot> {
  const member =
    message.member ??
    (message.webhookId
      ? null
      : await message.guild?.members.fetch(message.author.id).catch(() => null)) ??
    null;
  const avatarOptions = {
    size: options.avatarSize ?? 128,
    extension: 'png',
    forceStatic: true,
  } as const;
  return {
    author: {
      name: member?.displayName ?? message.author.displayName,
      username: message.author.username,
      color: member?.displayHexColor ?? null,
      avatarUrl: (member ?? message.author).displayAvatarURL(avatarOptions),
    },
    createdTimestamp: message.createdTimestamp,
    message: replyData(message),
    names: messageMentionNames(message, viewer),
  };
}

/**
 * Whether a person wrote `message`. Bots and webhooks can post any text under any name, and the
 * content of a system notice is not something its author said, so none of them are quotable.
 */
export function writtenByPerson(message: Message): boolean {
  return !message.author.bot && !message.webhookId && !message.system;
}

const readPermissions = PermissionFlagsBits.ViewChannel | PermissionFlagsBits.ReadMessageHistory;

/**
 * Whether `member` may read the history of `channel`. A thread takes its parent's permissions; a
 * private thread also needs membership (or Manage Threads).
 */
export async function canReadHistory(
  channel: GuildBasedChannel,
  member: GuildMember,
): Promise<boolean> {
  const permissions = channel.permissionsFor(member);
  if (!permissions?.has(readPermissions)) return false;
  if (
    channel.type === ChannelType.PrivateThread &&
    !permissions.has(PermissionFlagsBits.ManageThreads)
  ) {
    return Boolean(await channel.members.fetch({ member: member.id }).catch(() => null));
  }
  return true;
}

/**
 * A text channel of the interaction's guild whose history both the invoker and the bot may read,
 * or `null` (no cached guild, the bot is not in the server, another guild, or a missing read
 * permission). What `linkedMessage` checks before it fetches, and the quote's reply chain too.
 */
export async function readableChannel(
  interaction: InteractionContext,
  channelId: string,
): Promise<GuildTextBasedChannel | null> {
  const guild = interaction.guild;
  if (!guild || interaction.guildId !== guild.id) return null;
  const channel =
    guild.channels.cache.get(channelId) ??
    (await guild.channels.fetch(channelId).catch(() => null));
  if (!channel || channel.guildId !== guild.id || !channel.isTextBased()) return null;

  const [member, me] = await Promise.all([
    guild.members.fetch(interaction.user.id).catch(() => null),
    guild.members.me ?? guild.members.fetchMe().catch(() => null),
  ]);
  if (!member || !me) return null;
  if (!(await canReadHistory(channel, member)) || !(await canReadHistory(channel, me))) {
    return null;
  }
  return channel;
}

/**
 * Resolves `/bubble message:` (also `/caption message:`, the caption modal, `/quote message:` and
 * `?quote <link>` through `prefixContext`) to a message, or `null` for anything the invoker may not see: a bad
 * link, another guild, a channel outside this guild, a channel the invoker or the bot cannot read
 * the history of, or a missing message. The caller answers every `null` the same way, so the
 * reply never tells whether a message exists.
 */
export async function linkedMessage(
  interaction: InteractionContext,
  raw: string,
): Promise<Message | null> {
  const link = parseMessageLink(raw);
  const guild = interaction.guild;
  if (!link || !guild || interaction.guildId !== guild.id) return null;
  if (link.guildId !== null && link.guildId !== guild.id) return null;

  const channelId = link.channelId ?? interaction.channelId;
  if (!channelId) return null;
  const channel = await readableChannel(interaction, channelId);
  if (!channel) return null;

  const message = await channel.messages.fetch(link.messageId).catch(() => null);
  if (!message || message.guildId !== guild.id || message.channelId !== channel.id) return null;
  return message;
}
