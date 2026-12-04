import {
  ChannelFlags,
  ChannelType,
  type Guild,
  type GuildBasedChannel,
  type GuildChannel,
  type NewsChannel,
  PermissionFlagsBits,
  type TextChannel,
} from 'discord.js';
import type { DbOrTx } from '../../db/index.js';
import { logChannelId } from '../settings/store.js';

type OrdinaryTextChannel = TextChannel | NewsChannel;
const readHistory = PermissionFlagsBits.ViewChannel | PermissionFlagsBits.ReadMessageHistory;
const restrictedFlags = ChannelFlags.ChannelObfuscated | ChannelFlags.IsSpoilerChannel;

function ordinaryText(channel: GuildBasedChannel | undefined): channel is OrdinaryTextChannel {
  return channel?.type === ChannelType.GuildText || channel?.type === ChannelType.GuildAnnouncement;
}

function everyoneCanRead(channel: GuildChannel): boolean {
  const everyone = channel.guild.roles.everyone;
  return (
    everyone !== undefined &&
    !channel.flags.any(restrictedFlags) &&
    channel.permissionsFor(everyone, false).has(readHistory, false) &&
    // A role or individual deny can restrict a member even when @everyone can read.
    !channel.permissionOverwrites.cache.some(({ deny }) => deny.any(readHistory, false))
  );
}

/** Only copy signals from known public sources. Staff access alone is not proof of visibility. */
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
  if (!ordinaryText(source)) return false;

  const modId = logChannelId(db, guild.id, 'mod');
  if (!modId || modId === source.id || modId === channelId) return false;
  const destination = channels.get(modId);
  if (!ordinaryText(destination) || (source.nsfw && !destination.nsfw)) return false;
  if (!everyoneCanRead(source)) return false;
  if (source.parentId) {
    // Even an unsynced channel in a restricted category is excluded conservatively.
    const category = channels.get(source.parentId);
    if (category?.type !== ChannelType.GuildCategory || !everyoneCanRead(category)) return false;
  }

  const configId = logChannelId(db, guild.id, 'config');
  const economyId = logChannelId(db, guild.id, 'economy');
  return (
    configId !== source.id &&
    configId !== channelId &&
    economyId !== source.id &&
    economyId !== channelId
  );
}
