/**
 * The in-memory state of one Hall of Fame runner: its caches, failure memory and notices, and the
 * small helpers that read and write them. One object per runner, never copied.
 */
import type { Db } from '../../db/index.js';
import type { ConfigEvent } from '../logs/events.js';
import { logConfig } from '../logs/send.js';
import { hallOfFame as config } from './config.js';
import {
  type HallChannelInfo,
  type HallDiscord,
  type HallLogger,
  type HallSourceMessage,
  hallErrorKind,
} from './port.js';
import { type Debouncer, KeyedLock, TtlLru } from './queue.js';
import type { EmojiCount } from './score.js';
import type { HallEntry } from './store.js';

/** One piece of work for a message: what changed since the card was last drawn. */
export interface HallJob {
  guildId: string;
  channelId: string;
  messageId: string;
  /** A reaction was added: look for a new peak (and induct a message not yet in the hall). */
  reaction: boolean;
  /** The source message was edited: draw the card again. */
  edit: boolean;
  /** A reaction was removed: only refreshes an inducted message. */
  refresh: boolean;
}

export interface HallRunnerDeps {
  db: Db;
  discord: HallDiscord;
  logger: HallLogger;
  now?: () => number;
  /** Where blocked notices go: the config log channel by default. */
  report?: (guildId: string, event: ConfigEvent, now: number) => void;
}

export const keyOf = (guildId: string, messageId: string) => `${guildId}:${messageId}`;

interface Counter {
  remaining: number;
  threshold: number;
}

/**
 * Creates the state of a runner. `debouncer` is the runner's own (made in `runner.ts`, which also
 * owns the queue); it is kept here so `forget` and the jobs can cancel and schedule work.
 */
export function createHallState(deps: HallRunnerDeps, debouncer: Debouncer<HallJob>) {
  const { db, discord, logger } = deps;
  const now = deps.now ?? Date.now;
  const lock = new KeyedLock();
  const counters = new TtlLru<Counter>(config.counterCacheSize, config.counterTtlMs, now);
  /** When a posted message was last read and redrawn, whatever the reason. */
  const lastSync = new TtlLru<number>(config.counterCacheSize, config.counterTtlMs, now);
  /** When its reactors were last counted. */
  const lastCount = new TtlLru<number>(config.counterCacheSize, config.counterTtlMs, now);
  /** The per emoji counts its card shows, so an edit can redraw it without counting again. */
  const breakdowns = new TtlLru<readonly EmojiCount[]>(
    config.counterCacheSize,
    config.counterTtlMs,
    now,
  );
  /**
   * Authors that turned out to be bots, apps or webhooks (or this bot): a fetch only ever has to
   * find that out once, then every later reaction on their messages is dropped unread.
   */
  const botAuthors = new TtlLru<true>(config.botAuthorCacheSize, config.botAuthorTtlMs, now);
  const failures = new Map<string, number>();
  const report =
    deps.report ??
    ((guildId: string, event: ConfigEvent, at: number) => void logConfig(guildId, event, at));
  /**
   * Source channels (`guild:channel`) and guilds with no allowed channel (`guild:none`) staff were
   * just told about, so a busy channel or server does not flood the config log.
   */
  const noticed = new TtlLru<true>(1000, config.blockedNoticeMs, now);
  type ChannelPair = [HallChannelInfo | undefined, HallChannelInfo | undefined];
  /** Share a pending permission recheck and limit repeat REST lookups on a persistent mismatch. */
  const rechecks = new TtlLru<Promise<ChannelPair> | true>(1000, config.blockedNoticeMs, now);
  /** How often a redraw was put off for an image that failed to download, per message. */
  const imageRetries = new TtlLru<number>(config.counterCacheSize, config.counterTtlMs, now);
  /**
   * Source channels (and parents of threads) that were deleted a moment ago. An induction that
   * read its message before the delete event must not claim, or keep, a card for it.
   */
  const deletedChannels = new TtlLru<true>(1000, config.deletedChannelMemoryMs, now);

  /* ------------------------------------------------------------ failure memory */

  const noteFailure = (channelId: string) => {
    if (failures.size >= 1000) {
      for (const [id, until] of failures) if (until <= now()) failures.delete(id);
    }
    failures.set(channelId, now() + config.failureMemoryMs);
  };
  const isFailing = (channelId: string) => {
    const until = failures.get(channelId);
    if (until === undefined) return false;
    if (until <= now()) {
      failures.delete(channelId);
      // Reactions dropped while it failed never reached a countdown: none can be trusted now.
      counters.clear();
      return false;
    }
    return true;
  };

  /** Whether an author is known to be a bot, an app, a webhook or this bot, without a request. */
  const isKnownBot = (userId: string) =>
    userId === discord.botId ||
    botAuthors.get(userId) !== undefined ||
    discord.isKnownBotUser(userId);

  /**
   * Whether a fetched message was written by a bot, an app, a webhook or this bot, as the
   * eligibility guards see it. Remembers the author, so their next reactions skip the fetch.
   */
  const authorFacts = (message: HallSourceMessage) => {
    const bot = message.author.bot || message.author.id === discord.botId;
    if (bot || message.author.webhook) botAuthors.set(message.author.id, true);
    return { bot, webhook: message.author.webhook };
  };

  const sourceDeleted = (channelId: string, parentId: string | undefined) =>
    deletedChannels.get(channelId) !== undefined ||
    (parentId !== undefined && deletedChannels.get(parentId) !== undefined);

  const forget = (key: string) => {
    debouncer.cancel(key);
    counters.delete(key);
    lastSync.delete(key);
    lastCount.delete(key);
    breakdowns.delete(key);
    imageRetries.delete(key);
  };

  /** Tells staff why a reacted-to message of a channel cannot reach the hall. */
  function noticeBlocked(job: HallJob, reasons: string[]) {
    const { guildId, channelId, messageId } = job;
    const key = `${guildId}:${channelId}`;
    if (noticed.get(key)) return;
    noticed.set(key, true);
    report(guildId, { type: 'hall_blocked', guildId, channelId, messageId, reasons }, now());
  }

  /** Tells staff that people react in a server whose hall has no allowed channel to induct from. */
  function noticeNoAllowedChannels(guildId: string, hallChannelId: string) {
    const key = `${guildId}:none`;
    if (noticed.get(key)) return;
    noticed.set(key, true);
    report(guildId, { type: 'hall_no_allowed_channels', guildId, hallChannelId }, now());
  }

  /* ----------------------------------------------------------------- Discord I/O */

  async function channelInfo(guildId: string, channelId: string, refresh = false) {
    try {
      return await discord.channel(guildId, channelId, refresh);
    } catch (error) {
      const kind = hallErrorKind(error);
      if (kind === 'unknown-channel' || kind === 'forbidden') {
        noteFailure(channelId);
        logger.debug(`Hall of Fame cannot see channel ${channelId} (${kind})`);
      } else {
        logger.warn(`Hall of Fame could not look up channel ${channelId}`, error);
      }
      return undefined;
    }
  }

  async function discardHallMessage(entry: Pick<HallEntry, 'hallChannelId' | 'hallMessageId'>) {
    if (entry.hallMessageId === null) return;
    try {
      await discord.deleteHall(entry.hallChannelId, entry.hallMessageId);
    } catch (error) {
      if (hallErrorKind(error) !== 'unknown-message') {
        logger.warn(`Hall of Fame could not delete hall message ${entry.hallMessageId}`, error);
      }
    }
  }
  return {
    db,
    discord,
    logger,
    now,
    lock,
    debouncer,
    counters,
    lastSync,
    lastCount,
    breakdowns,
    failures,
    noticed,
    rechecks,
    imageRetries,
    deletedChannels,
    /** Set by `stop()`. Read it from here every time: a copy would never see the stop. */
    stopped: false,
    noteFailure,
    isFailing,
    isKnownBot,
    authorFacts,
    sourceDeleted,
    forget,
    noticeBlocked,
    noticeNoAllowedChannels,
    channelInfo,
    discardHallMessage,
  };
}

/** What the runner remembers between jobs, shared by `induct.ts`, `sync.ts` and `recover.ts`. */
export type HallState = ReturnType<typeof createHallState>;
