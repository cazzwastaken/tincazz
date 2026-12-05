import {
  ChannelType,
  type Guild,
  type GuildBasedChannel,
  type GuildMember,
  type NewsChannel,
  PermissionFlagsBits,
  type TextChannel,
} from 'discord.js';

const readSource = PermissionFlagsBits.ViewChannel | PermissionFlagsBits.ReadMessageHistory;

function readableSource(
  channel: GuildBasedChannel | null,
  guild: Guild,
  actor: GuildMember,
  bot: GuildMember,
): channel is TextChannel | NewsChannel {
  return (
    (channel?.type === ChannelType.GuildText || channel?.type === ChannelType.GuildAnnouncement) &&
    channel.guildId === guild.id &&
    channel.permissionsFor(actor)?.has(readSource) === true &&
    channel.permissionsFor(bot)?.has(readSource) === true
  );
}

/** The caller has already fetched the moderator and guild for the server-level checks. */
export async function canReadDynoSource(guild: Guild, actor: GuildMember, channelId: string) {
  try {
    const [channel, bot] = await Promise.all([
      guild.channels.fetch(channelId, { force: true }),
      guild.members.fetchMe({ force: true }),
    ]);
    return readableSource(channel, guild, actor, bot);
  } catch {
    return false;
  }
}

/** One fresh channel listing, even when this user's imported cases came from many channels. */
export async function readableDynoSources(guild: Guild, actor: GuildMember) {
  try {
    const [channels, bot] = await Promise.all([
      guild.channels.fetch(),
      guild.members.fetchMe({ force: true }),
    ]);
    const ids: string[] = [];
    for (const channel of channels.values()) {
      if (readableSource(channel, guild, actor, bot)) ids.push(channel.id);
    }
    return ids;
  } catch {
    return [];
  }
}
