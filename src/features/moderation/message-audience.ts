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
import { type AudienceGaps, audienceGaps, type ChannelFacts } from '../halloffame/eligibility.js';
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

/** Why a channel's message and AutoMod signals are not logged. */
export type SignalBlock =
  | { kind: 'unavailable' }
  | { kind: 'unsupported' }
  | { kind: 'no-mod-log' }
  | { kind: 'mod-log-unusable' }
  | { kind: 'log-channel' }
  | { kind: 'nsfw' }
  /** Gaps is undefined when roles or overwrites could not be read. */
  | { kind: 'audience'; gaps?: AudienceGaps };

/**
 * Whether everyone who can see the log destination could already see and read the history of the
 * source, by the Hall of Fame's audience guard (`audienceGaps`): the source's audience needs View
 * Channel and Read Message History, the destination's only View Channel (a history deny there
 * would not hide new cards). Unknown roles or overwrites fail closed, and it can refuse more than
 * needed: a staff role that sees the source only through another role is not proven to.
 */
function audienceBlock(
  guild: Guild,
  source: OrdinaryTextChannel,
  destination: OrdinaryTextChannel,
): SignalBlock | undefined {
  const botId = container.client.user?.id;
  if (!botId) return { kind: 'audience' };
  const gaps = audienceGaps(
    facts(guild, source, botId, readHistory),
    facts(guild, destination, botId, PermissionFlagsBits.ViewChannel),
  );
  if (!gaps) return { kind: 'audience' };
  const covered =
    gaps.extra.length === 0 && gaps.undenied.length === 0 && gaps.unmatchedAllows.length === 0;
  return covered ? undefined : { kind: 'audience', gaps };
}

/** Why signals from a channel can't be logged, or undefined when they can. Never widens access. */
export function channelSignalBlock(
  db: DbOrTx,
  guild: Guild,
  channelId: string,
): SignalBlock | undefined {
  return signalBlock(db, guild, channelId, logChannelId(db, guild.id, 'mod'));
}

function signalBlock(
  db: DbOrTx,
  guild: Guild,
  channelId: string,
  modId: string | undefined,
): SignalBlock | undefined {
  if (!guild.available) return { kind: 'unavailable' };
  const channels = guild.channels.cache;
  const channel = channels.get(channelId);
  if (!channel) return { kind: 'unavailable' };

  // Public text threads inherit their parent's audience and age restriction. Never consider
  // private threads, forum/media posts, or voice/stage text chats (which can require Connect).
  let source = channel;
  if (
    channel.type === ChannelType.PublicThread ||
    channel.type === ChannelType.AnnouncementThread
  ) {
    const parent = channel.parentId && channels.get(channel.parentId);
    if (!parent || channel.flags.any(restrictedFlags)) return { kind: 'unsupported' };
    source = parent;
  }
  if (!ordinaryText(source) || source.flags.any(restrictedFlags)) return { kind: 'unsupported' };

  if (!modId) return { kind: 'no-mod-log' };
  if (modId === source.id || modId === channelId) return { kind: 'log-channel' };
  const destination = channels.get(modId);
  if (!ordinaryText(destination) || destination.flags.has(ChannelFlags.ChannelObfuscated)) {
    return { kind: 'mod-log-unusable' };
  }
  if (source.nsfw && !destination.nsfw) return { kind: 'nsfw' };

  const configId = logChannelId(db, guild.id, 'config');
  const economyId = logChannelId(db, guild.id, 'economy');
  if (
    configId === source.id ||
    configId === channelId ||
    economyId === source.id ||
    economyId === channelId
  ) {
    return { kind: 'log-channel' };
  }
  return audienceBlock(guild, source, destination);
}

/** Only copy signals the log's readers could already read in the source. Never widens access. */
export function canLogChannelSignal(db: DbOrTx, guild: Guild, channelId: string): boolean {
  return channelSignalBlock(db, guild, channelId) === undefined;
}

export interface SignalRoute {
  channelId: string;
  allowed(): boolean;
}

/** Bind a protected event to the route checked on arrival, and check it again before transport. */
export function bindSignalRoute(
  db: DbOrTx,
  guild: Guild,
  sourceId: string,
): SignalRoute | undefined {
  const channelId = logChannelId(db, guild.id, 'mod');
  if (!channelId || signalBlock(db, guild, sourceId, channelId)) return;
  return {
    channelId,
    allowed() {
      return (
        logChannelId(db, guild.id, 'mod') === channelId &&
        signalBlock(db, guild, sourceId, channelId) === undefined
      );
    },
  };
}

export interface MessageLogCoverage {
  /** Text and announcement channels, the log channels left out. */
  checked: number;
  /** Of those, the ones whose edits, deletes and AutoMod actions can be logged. */
  passing: number;
  /** When none pass, why, with an example where there is one. */
  whyNone?: string;
}

function who(guild: Guild, id: string): string {
  if (id === guild.id) return '@everyone';
  return guild.roles.cache.has(id) ? `<@&${id}>` : `<@${id}>`;
}

function explain(guild: Guild, block: SignalBlock, channelId: string): string {
  const channel = `<#${channelId}>`;
  switch (block.kind) {
    case 'no-mod-log':
      return 'No mod log is set. Set one with `/settings logs set`.';
    case 'mod-log-unusable':
      return 'The mod log channel is gone or its permissions cannot be checked. Set another with `/settings logs set`.';
    case 'nsfw':
      return `${channel} and the others are age-restricted and the mod log channel isn't.`;
    case 'audience': {
      const gaps = block.gaps;
      if (!gaps) return "Some roles or channel overwrites couldn't be read, so nothing is logged.";
      const [extra] = gaps.extra;
      if (extra) {
        return `${who(guild, extra)} can see the mod log channel but can't read ${channel} on its own. Give staff an allow overwrite for View Channel and Read Message History on the channels (or their synced category), or hide the mod log from it.`;
      }
      const [undenied] = gaps.undenied;
      if (undenied) {
        return `${channel} hides itself from ${who(guild, undenied)}, but the mod log channel doesn't deny it View Channel.`;
      }
      const [allowed] = gaps.unmatchedAllows;
      return `${channel} hides itself from a role, and the mod log lets ${allowed ? who(guild, allowed) : 'a role'} in by overwrite while ${channel} doesn't.`;
    }
    default:
      return 'None of the text channels can be logged.';
  }
}

/**
 * How many of the server's text channels pass the message log privacy check, and when none do,
 * why. For `/settings show` and `/settings logs messages`; reads only the cache.
 */
export function messageLogCoverage(db: DbOrTx, guild: Guild): MessageLogCoverage {
  let checked = 0;
  let passing = 0;
  const blocks = new Map<
    SignalBlock['kind'],
    { block: SignalBlock; channelId: string; count: number }
  >();
  for (const channel of guild.channels.cache.values()) {
    if (!ordinaryText(channel)) continue;
    const block = channelSignalBlock(db, guild, channel.id);
    if (block?.kind === 'log-channel') continue;
    checked++;
    if (!block) {
      passing++;
      continue;
    }
    const seen = blocks.get(block.kind);
    if (seen) seen.count++;
    else blocks.set(block.kind, { block, channelId: channel.id, count: 1 });
  }
  if (passing > 0 || checked === 0) return { checked, passing };
  const top = [...blocks.values()].sort((a, b) => b.count - a.count)[0];
  return { checked, passing, whyNone: top && explain(guild, top.block, top.channelId) };
}
