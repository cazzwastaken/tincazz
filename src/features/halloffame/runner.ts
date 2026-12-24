import { container } from '@sapphire/framework';
import type { Client } from 'discord.js';
import { honeypot } from '../honeypot/store.js';
import { hallOfFame as config } from './config.js';
import { createHallDiscord } from './discord.js';
import { type ChannelFacts, channelEligibility } from './eligibility.js';
import { induct } from './induct.js';
import { Debouncer, JobQueue } from './queue.js';
import { dropAbandonedClaim, recover } from './recover.js';
import { createHallState, type HallJob, type HallRunnerDeps, keyOf } from './runner-state.js';
import { countdown } from './score.js';
import {
  deleteHallEntriesByHallChannel,
  deleteHallEntriesBySourceChannel,
  deleteHallEntry,
  getHallEntry,
  type HallEntry,
  hallAllowedChannels,
  hallSettings,
  markHallMessagesRemoved,
  publishingHallEntriesBySourceChannel,
} from './store.js';
import { sync } from './sync.js';

export type { HallJob, HallRunnerDeps } from './runner-state.js';

export interface HallReactionAdd {
  guildId: string;
  channelId: string;
  messageId: string;
  userId: string;
  /** From the raw payload (`message_author_id`), when Discord sends it. */
  messageAuthorId?: string | undefined;
  isBot: boolean;
  burst: boolean;
  emoji?: { id: string | null; name: string | null } | undefined;
}

export interface HallRunner {
  onReactionAdd(event: HallReactionAdd): void;
  /** A reaction was removed (or all or one emoji cleared) on a message. */
  onReactionChange(event: { guildId: string; channelId: string; messageId: string }): void;
  onMessageUpdate(guildId: string, messageId: string): void;
  onSourceMessagesDeleted(guildId: string, messageIds: readonly string[]): Promise<void>;
  onSourceChannelDeleted(channelId: string): Promise<HallEntry[]>;
  /** Hall posts that were deleted become tombstones; returns the entries that were posted. */
  onHallMessagesDeleted(guildId: string, hallMessageIds: readonly string[]): HallEntry[];
  /** Deletes the entries that lived in a deleted hall channel and returns them. */
  onHallChannelDeleted(channelId: string): HallEntry[];
  /** Adopts or releases claims left `publishing`. With `all` even a fresh claim counts. */
  recover(options?: { all?: boolean }): Promise<void>;
  /**
   * Forgets that channels were unreadable, such as after staff fixed permissions, and the
   * countdowns of reactions still needed, which went stale while the channel was muted.
   */
  forgetFailures(channelId?: string): void;
  /** Resolves when the queue is empty and nothing is running (debounce timers excluded). */
  idle(): Promise<void>;
  stop(): void;
}

const mergeJobs = (a: HallJob, b: HallJob): HallJob => ({
  ...b,
  reaction: a.reaction || b.reaction,
  edit: a.edit || b.edit,
  refresh: a.refresh || b.refresh,
});

/**
 * The runner: the queue, the debouncer and the event entry points. The work itself is in
 * `induct.ts`, `sync.ts` and `recover.ts`, over the state made by `createHallState`.
 */
export function createHallRunner(deps: HallRunnerDeps): HallRunner {
  const now = deps.now ?? Date.now;

  /* -------------------------------------------------------------- queue plumbing */

  const queue = new JobQueue<HallJob>({
    concurrency: config.queueConcurrency,
    cap: config.queueCap,
    key: (job) => keyOf(job.guildId, job.messageId),
    merge: mergeJobs,
    run: (job) => processJob(job),
    onError: (job, error) =>
      deps.logger.warn(
        `Hall of Fame job for message ${job.messageId} in ${job.guildId} failed`,
        error,
      ),
  });

  const debouncer = new Debouncer<HallJob>({
    delayMs: config.debounceMs,
    maxWaitMs: config.maxWaitMs,
    merge: mergeJobs,
    now,
    fire: (key, job) => {
      if (state.stopped) return;
      if (queue.push(job) === 'dropped') {
        // The next reaction triggers it again, so nothing may keep it from being counted.
        state.counters.delete(key);
        deps.logger.debug(`Hall of Fame queue is full, dropped message ${job.messageId}`);
      }
    },
  });

  // Made after the debouncer it holds; `fire` above only runs later, from a timer.
  const state = createHallState(deps, debouncer);
  const {
    db,
    discord,
    logger,
    lock,
    counters,
    failures,
    noticed,
    rechecks,
    deletedChannels,
    noteFailure,
    isFailing,
    isKnownBot,
    forget,
    noticeNoAllowedChannels,
    discardHallMessage,
  } = state;

  async function processJob(job: HallJob): Promise<void> {
    if (state.stopped) return;
    const key = keyOf(job.guildId, job.messageId);
    await lock.run(key, async () => {
      if (state.stopped) return;
      const entry = getHallEntry(db, job.guildId, job.messageId);
      if (!entry) {
        if (job.reaction) await induct(state, job);
        return;
      }
      // `publishing` belongs to whoever claimed it; `removed` is a tombstone.
      if (entry.status === 'posted') await sync(state, entry, job);
    });
  }

  /* ---------------------------------------------------------------------- events */

  function onReactionAdd(event: HallReactionAdd): void {
    if (state.stopped) return;
    const { guildId, channelId, messageId } = event;
    if (event.burst || event.isBot || event.userId === discord.botId) return;
    if (event.messageAuthorId !== undefined) {
      // Self-reactions never count.
      if (event.messageAuthorId === event.userId) return;
      // Bots, apps and webhooks are never inducted, and neither is this bot's own giveaways
      // and cards. Judged from what is already known; an author not known yet is
      // found out by the first fetch and remembered (`botAuthors`).
      if (isKnownBot(event.messageAuthorId)) return;
    }
    const settings = hallSettings(db, guildId);
    if (settings.channelId === undefined) return;
    const key = keyOf(guildId, messageId);
    if (isFailing(channelId) || isFailing(settings.channelId)) {
      // Dropped without counting down, so the message's "reactions still needed" is stale now.
      counters.delete(key);
      return;
    }

    // Not cached: only the id is certain, so its parent or category may still be allowed.
    const facts: ChannelFacts = discord.peekChannel(guildId, channelId) ?? {
      id: channelId,
      ancestryUnknown: true,
      isThread: false,
      isPrivateThread: false,
      nsfw: false,
      audience: undefined,
      overwrites: undefined,
    };
    const verdict = channelEligibility(
      settings,
      hallAllowedChannels(db, guildId),
      honeypot(db, guildId).channelId,
      facts,
    );
    if (!verdict.ok) {
      if (verdict.reason === 'no-allowed-channels') {
        noticeNoAllowedChannels(guildId, settings.channelId);
      }
      return;
    }

    const entry = getHallEntry(db, guildId, messageId);
    if (entry && entry.status !== 'posted') return;
    if (!entry) {
      const counter = counters.get(key);
      if (counter && counter.threshold === settings.threshold) {
        const step = countdown(counter.remaining);
        if (!step.ready) {
          counters.set(key, { ...counter, remaining: step.remaining });
          return;
        }
      }
      counters.delete(key);
    }
    debouncer.schedule(key, {
      guildId,
      channelId,
      messageId,
      reaction: true,
      edit: false,
      refresh: false,
    });
  }

  function onReactionChange(event: { guildId: string; channelId: string; messageId: string }) {
    if (state.stopped || isFailing(event.channelId)) return;
    // With no hall channel (cleared) reactions are not followed at all: a recount would also pick
    // up reactions added since, which the clear promised to ignore. Edits and deletes still are.
    if (hallSettings(db, event.guildId).channelId === undefined) return;
    const entry = getHallEntry(db, event.guildId, event.messageId);
    if (entry?.status !== 'posted') return;
    debouncer.schedule(keyOf(event.guildId, event.messageId), {
      guildId: event.guildId,
      channelId: entry.channelId,
      messageId: event.messageId,
      reaction: false,
      edit: false,
      refresh: true,
    });
  }

  function onMessageUpdate(guildId: string, messageId: string) {
    if (state.stopped) return;
    const entry = getHallEntry(db, guildId, messageId);
    if (entry?.status !== 'posted') return;
    debouncer.schedule(keyOf(guildId, messageId), {
      guildId,
      channelId: entry.channelId,
      messageId,
      reaction: false,
      edit: true,
      refresh: false,
    });
  }

  async function onSourceMessagesDeleted(guildId: string, messageIds: readonly string[]) {
    for (const messageId of messageIds) {
      const key = keyOf(guildId, messageId);
      forget(key);
      // Always through the lock, even with no row yet: an induction of this message may be between
      // its fetch and its claim, and the post it is about to make must be deleted right after.
      await lock.run(key, async () => {
        // Row first, then the hall message, so the hall message's own delete event is a no-op.
        if (getHallEntry(db, guildId, messageId)?.status === 'publishing') {
          await dropAbandonedClaim(state, guildId, messageId);
          return;
        }
        const removed = deleteHallEntry(db, guildId, messageId);
        if (removed?.status === 'posted') await discardHallMessage(removed);
      });
    }
  }

  async function onSourceChannelDeleted(channelId: string) {
    // Remembered before anything else: an induction that read its message already will find no
    // row to delete, so it has to see this itself. Reactions that arrive meanwhile are dropped.
    deletedChannels.set(channelId, true);
    noteFailure(channelId);
    // A claim still `publishing` may have a card that nothing records: its row stays until the
    // card has been looked for.
    const claims = publishingHallEntriesBySourceChannel(db, channelId);
    const rows = deleteHallEntriesBySourceChannel(db, channelId, { keepPublishing: true });
    for (const row of rows) {
      forget(keyOf(row.guildId, row.messageId));
      if (row.status === 'posted') await discardHallMessage(row);
    }
    for (const claim of claims) {
      const key = keyOf(claim.guildId, claim.messageId);
      forget(key);
      // Through the lock: an induction may still be sending (and then discards its own card).
      await lock.run(key, () => dropAbandonedClaim(state, claim.guildId, claim.messageId));
      if (getHallEntry(db, claim.guildId, claim.messageId) === undefined) rows.push(claim);
    }
    return rows;
  }

  function onHallMessagesDeleted(guildId: string, hallMessageIds: readonly string[]) {
    const rows = markHallMessagesRemoved(db, [...hallMessageIds], now());
    for (const row of rows) forget(keyOf(row.guildId, row.messageId));
    return rows.filter((row) => row.guildId === guildId);
  }

  function onHallChannelDeleted(channelId: string) {
    failures.delete(channelId);
    const rows = deleteHallEntriesByHallChannel(db, channelId);
    for (const row of rows) forget(keyOf(row.guildId, row.messageId));
    return rows;
  }

  return {
    onReactionAdd,
    onReactionChange,
    onMessageUpdate,
    onSourceMessagesDeleted,
    onSourceChannelDeleted,
    onHallMessagesDeleted,
    onHallChannelDeleted,
    recover: (options) => recover(state, options),
    forgetFailures: (channelId) => {
      if (channelId === undefined) failures.clear();
      else failures.delete(channelId);
      // Staff just changed something: say again if it is still blocked.
      noticed.clear();
      rechecks.clear();
      // Reactions that arrived while a channel was muted were dropped before the countdown, so a
      // message may be past the threshold with its "reactions still needed" counter unchanged.
      // The counters only save fetches, so all of them go.
      counters.clear();
    },
    idle: () => queue.idle(),
    stop: () => {
      state.stopped = true;
      debouncer.clear();
      queue.clear();
    },
  };
}

/* ------------------------------------------------------------ the running instance */

let current: HallRunner | undefined;

/**
 * Starts the Hall of Fame runner (call from the ready listener). Claims left `publishing` by a
 * previous run are adopted or released at once, and again every hour. Returns a stop function.
 */
export function startHallOfFame(client: Client<true>): () => void {
  const { db, logger } = container;
  const runner = createHallRunner({ db, discord: createHallDiscord(client), logger });
  const uninstall = installHallRunner(runner);
  const recover = (all: boolean) =>
    void runner
      .recover({ all })
      .catch((error) => logger.warn('Hall of Fame recovery failed', error));
  recover(true);
  const timer = setInterval(() => recover(false), config.recoveryIntervalMs);
  timer.unref();
  return () => {
    clearInterval(timer);
    uninstall();
  };
}

/**
 * Makes `runner` the one the listeners feed, stopping the previous one. Returns a function that
 * stops it and uninstalls it. `startHallOfFame` uses this; tests install a stub.
 */
export function installHallRunner(runner: HallRunner): () => void {
  current?.stop();
  current = runner;
  return () => {
    runner.stop();
    if (current === runner) current = undefined;
  };
}

/** A reaction was added (a no-op until `startHallOfFame` ran). */
export function onReactionAdd(event: HallReactionAdd): void {
  current?.onReactionAdd(event);
}

/** A reaction was removed, or all of a message's (or one emoji's) reactions were cleared. */
export function onReactionChange(event: {
  guildId: string;
  channelId: string;
  messageId: string;
}): void {
  current?.onReactionChange(event);
}

export function onMessageUpdate(guildId: string, messageId: string): void {
  current?.onMessageUpdate(guildId, messageId);
}

export async function onSourceMessagesDeleted(
  guildId: string,
  messageIds: readonly string[],
): Promise<void> {
  await current?.onSourceMessagesDeleted(guildId, messageIds);
}

export async function onSourceChannelDeleted(channelId: string): Promise<HallEntry[]> {
  return (await current?.onSourceChannelDeleted(channelId)) ?? [];
}

export function onHallMessagesDeleted(
  guildId: string,
  hallMessageIds: readonly string[],
): HallEntry[] {
  return current?.onHallMessagesDeleted(guildId, hallMessageIds) ?? [];
}

export function onHallChannelDeleted(channelId: string): HallEntry[] {
  return current?.onHallChannelDeleted(channelId) ?? [];
}

/** Forgets channels remembered as unreadable (after staff changed the hall channel or permissions). */
export function forgetHallFailures(channelId?: string): void {
  current?.forgetFailures(channelId);
}
