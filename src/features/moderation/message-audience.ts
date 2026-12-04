import { container } from '@sapphire/framework';
import {
  ChannelFlags,
  ChannelType,
  type Guild,
  type GuildBasedChannel,
  type NewsChannel,
  PermissionFlagsBits,
  type TextChannel,
} from 'discord.js';
import type { DbOrTx } from '../../db/index.js';
import { channelAccess } from '../halloffame/discord.js';
import { audienceCovers, type ChannelFacts } from '../halloffame/eligibility.js';
import { logChannelId } from '../settings/store.js';

type OrdinaryTextChannel = TextChannel | NewsChannel;
const readHistory = PermissionFlagsBits.ViewChannel | PermissionFlagsBits.ReadMessageHistory;
const restrictedFlags = ChannelFlags.ChannelObfuscated | ChannelFlags.IsSpoilerChannel;

function ordinaryText(channel: GuildBasedChannel | undefined): channel is OrdinaryTextChannel {
  return channel?.type === ChannelType.GuildText || channel?.type === ChannelType.GuildAnnouncement;
}

function facts(
  guild: Guild,
  channel: OrdinaryTextChannel,
  botId: string,
  required: bigint,
): ChannelFacts {
  return {
    id: channel.id,
    isThread: false,
    isPrivateThread: false,
    nsfw: channel.nsfw,
    ...channelAccess(guild, channel, botId, required),
  };
}

/**
 * Whether everyone who can see the log destination could already see and read the history of the
 * source, by the Hall of Fame's audience guard (`audienceCovers`): the source's audience needs View
 * Channel and Read Message History, the destination's only View Channel (a history deny there
 * would not hide new cards). Unknown roles or overwrites fail closed, and it can refuse more than
 * needed: a staff role that sees the source only through another role is not proven to.
 */
function audienceCanRead(
  guild: Guild,
  source: OrdinaryTextChannel,
  destination: OrdinaryTextChannel,
): boolean {
  const botId = container.client.user?.id;
  if (!botId) return false;
  return audienceCovers(
    facts(guild, source, botId, readHistory),
    facts(guild, destination, botId, PermissionFlagsBits.ViewChannel),
  );
}

/** Only copy signals the log's readers could already read in the source. Never widens access. */
export function canLogChannelSignal(db: DbOrTx, guild: Guild, channelId: string): boolean {
  if (!guild.available) return false;
  const channels = guild.channels.cache;
  const channel = channels.get(channelId);
  if (!channel) return false;

  // Public text threads inherit their parent's audience and age restriction. Never consider
  // private threads, forum/media posts, or voice/stage text chats (which can require Connect).
  let source = channel;
  if (
    channel.type === ChannelType.PublicThread ||
    channel.type === ChannelType.AnnouncementThread
  ) {
    const parent = channel.parentId && channels.get(channel.parentId);
    if (!parent || channel.flags.any(restrictedFlags)) return false;
    source = parent;
  }
  if (!ordinaryText(source) || source.flags.any(restrictedFlags)) return false;

  const modId = logChannelId(db, guild.id, 'mod');
  if (!modId || modId === source.id || modId === channelId) return false;
  const destination = channels.get(modId);
  if (!ordinaryText(destination) || (source.nsfw && !destination.nsfw)) return false;

  const configId = logChannelId(db, guild.id, 'config');
  const economyId = logChannelId(db, guild.id, 'economy');
  if (
    configId === source.id ||
    configId === channelId ||
    economyId === source.id ||
    economyId === channelId
  ) {
    return false;
  }
  return audienceCanRead(guild, source, destination);
}
