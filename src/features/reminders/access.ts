import { type GuildBasedChannel, type GuildMember, PermissionFlagsBits } from 'discord.js';

const { ViewChannel, SendMessages, SendMessagesInThreads } = PermissionFlagsBits;

function canPost(channel: GuildBasedChannel, member: GuildMember): boolean {
  const send = channel.isThread() ? SendMessagesInThreads : SendMessages;
  return channel.permissionsFor(member)?.has([ViewChannel, send]) ?? false;
}

/**
 * Who stops a reminder from being posted in a channel: `'bot'` when Tincazz cannot view it or send
 * there (Send Messages in Threads for a thread), `'owner'` when the owner left, is timed out or
 * cannot send there either. Null when both can. Checked at creation and again at delivery.
 */
export function channelBlocker(
  channel: GuildBasedChannel,
  owner: GuildMember | null,
  me: GuildMember,
): 'owner' | 'bot' | null {
  if (!canPost(channel, me)) return 'bot';
  if (!owner || owner.isCommunicationDisabled() || !canPost(channel, owner)) return 'owner';
  return null;
}
