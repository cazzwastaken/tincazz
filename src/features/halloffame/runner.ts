import { container } from '@sapphire/framework';
import { type Client, MessageType } from 'discord.js';
import type { Db } from '../../db/index.js';
import { honeypot } from '../honeypot/store.js';
import type { ConfigEvent } from '../logs/events.js';
import { logConfig } from '../logs/send.js';
import { blockedReasons, missingPermissions, noticedReasons } from './blocked.js';
import {
  type HallCardInput,
  hallAttachmentNames,
  hallCard,
  hallRenderHash,
  hallUploadName,
  isRenderableEmoji,
  jumpUrl,
} from './cards.js';
import { hallOfFame as config } from './config.js';
import { describeMessage, type HallImage, replySnippet } from './content.js';
import { createHallDiscord } from './discord.js';
import { type ChannelFacts, channelEligibility, eligibility } from './eligibility.js';
import {
  type HallChannelInfo,
  type HallDiscord,
  type HallFile,
  type HallLogger,
  type HallPost,
  type HallSourceMessage,
  hallErrorKind,
} from './port.js';
import { Debouncer, JobQueue, KeyedLock, TtlLru } from './queue.js';
import {
  countdown,
  type EmojiCount,
  emojisToFetch,
  mightQualify,
  normalReactionTotal,
  ReactorTally,
  reactionsNeeded,
  topBreakdown,
} from './score.js';
import {
  abandonedHallClaims,
  bumpHallPeak,
  claimHallEntry,
  deleteHallEntriesByHallChannel,
  deleteHallEntriesBySourceChannel,
  deleteHallEntry,
  getHallEntry,
  type HallEntry,
  hallAllowedChannels,
  hallSettings,
  hallUploadedImages,
  markHallMessagesRemoved,
  markHallPosted,
  publishingHallEntriesBySourceChannel,
  releaseHallClaim,
  setHallRenderedHash,
} from './store.js';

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

export interface HallRunnerDeps {
  db: Db;
  discord: HallDiscord;
  logger: HallLogger;
  now?: () => number;
  /** Where blocked notices go: the config log channel by default. */
  report?: (guildId: string, event: ConfigEvent, now: number) => void;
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

const keyOf = (guildId: string, messageId: string) => `${guildId}:${messageId}`;

const mergeJobs = (a: HallJob, b: HallJob): HallJob => ({
  ...b,
  reaction: a.reaction || b.reaction,
  edit: a.edit || b.edit,
  refresh: a.refresh || b.refresh,
});

interface Counter {
  remaining: number;
  threshold: number;
}

interface Tallied {
  tally: ReactorTally;
  /** Counting stopped at the threshold, so the count is a lower bound. */
  early: boolean;
  /** Some emoji or users were not fetched, so the count may be low. */
  truncated: boolean;
}

export function createHallRunner(deps: HallRunnerDeps): HallRunner {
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
  let stopped = false;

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

  /* -------------------------------------------------------------- queue plumbing */

  const queue = new JobQueue<HallJob>({
    concurrency: config.queueConcurrency,
    cap: config.queueCap,
    key: (job) => keyOf(job.guildId, job.messageId),
    merge: mergeJobs,
    run: (job) => processJob(job),
    onError: (job, error) =>
      logger.warn(`Hall of Fame job for message ${job.messageId} in ${job.guildId} failed`, error),
  });

  const debouncer = new Debouncer<HallJob>({
    delayMs: config.debounceMs,
    maxWaitMs: config.maxWaitMs,
    merge: mergeJobs,
    now,
    fire: (key, job) => {
      if (stopped) return;
      if (queue.push(job) === 'dropped') {
        // The next reaction triggers it again, so nothing may keep it from being counted.
        counters.delete(key);
        logger.debug(`Hall of Fame queue is full, dropped message ${job.messageId}`);
      }
    },
  });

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

  /** Counts distinct people over the emoji of a message; throws if a fetch fails. */
  async function tallyReactors(
    message: HallSourceMessage,
    stopAt: number | undefined,
  ): Promise<Tallied> {
    const tally = new ReactorTally(message.author.id);
    const byEmoji = new Map(message.reactions.map((reaction) => [reaction.emoji, reaction]));
    const withReactors = message.reactions.filter((reaction) => reaction.normal > 0);
    const picked = emojisToFetch(message.reactions);
    let early = false;
    let truncated = withReactors.length > picked.length;
    for (const entry of picked) {
      if (stopAt !== undefined && tally.enough(stopAt)) {
        early = true;
        break;
      }
      const reaction = byEmoji.get(entry.emoji);
      if (!reaction) continue;
      const users = await discord.fetchReactors(
        message.channelId,
        message.id,
        reaction.key,
        config.reactorPageSize,
      );
      if (users.length >= config.reactorPageSize) truncated = true;
      // Bots never count (the API flags them); this bot's own seeding reactions are left out by
      // id too, in case a user object ever came without the flag.
      tally.add(
        reaction.emoji,
        users.filter((user) => user.id !== discord.botId),
      );
    }
    return { tally, early, truncated };
  }

  /* ---------------------------------------------------------------------- cards */

  async function cardInput(
    message: HallSourceMessage,
    options: {
      guildId: string;
      peak: number;
      threshold: number;
      perEmoji: readonly EmojiCount[];
      channelName: string | undefined;
    },
  ): Promise<HallCardInput> {
    const { author } = message;
    let profile: { displayName: string; avatarUrl: string } | undefined;
    try {
      profile = await discord.profile(options.guildId, author.id);
    } catch {
      profile = undefined;
    }
    const body = describeMessage(message.facts);
    return {
      author: {
        id: author.id,
        displayName: profile?.displayName ?? author.displayName,
        username: author.username,
        avatarUrl: profile?.avatarUrl ?? author.avatarUrl,
      },
      source: {
        guildId: options.guildId,
        channelId: message.channelId,
        messageId: message.id,
        channelName: options.channelName,
        createdAt: message.createdAt,
      },
      body,
      reply: message.reply
        ? {
            authorName: message.reply.authorName,
            snippet: replySnippet(message.reply.content, message.reply.hasMedia),
          }
        : undefined,
      peak: options.peak,
      threshold: options.threshold,
      breakdown: topBreakdown(options.perEmoji, undefined, isRenderableEmoji),
      // Planned: every image. `attachImages` narrows it to what was actually uploaded.
      uploaded: body.images.map((image, index) => hallUploadName(image, index)),
    };
  }

  /**
   * Downloads the images. One that fails to download is in `failed` (it may work next time); one
   * that breaks the size caps is skipped for good and is not.
   */
  async function downloadImages(
    images: readonly HallImage[],
  ): Promise<{ files: HallFile[]; failed: HallImage[] }> {
    const results = await Promise.allSettled(images.map((image) => discord.download(image.url)));
    const files: HallFile[] = [];
    const failed: HallImage[] = [];
    let total = 0;
    results.forEach((result, index) => {
      const image = images[index];
      if (!image) return;
      if (result.status !== 'fulfilled') {
        failed.push(image);
        return;
      }
      const size = result.value.length;
      if (size === 0 || size > config.maxImageBytes || total + size > config.maxImageBytesTotal) {
        return;
      }
      total += size;
      files.push({ name: hallUploadName(image, index), data: result.value });
    });
    return { files, failed };
  }

  /** Narrows `input.uploaded` to the files and returns exactly those the card references. */
  function attachImages(input: HallCardInput, files: readonly HallFile[]): HallFile[] {
    input.uploaded = files.map((file) => file.name);
    const referenced = new Set(hallAttachmentNames(input));
    return files.filter((file) => referenced.has(file.name));
  }

  /** The ids of the source images the card shows as uploaded files. */
  function uploadedImageIds(input: HallCardInput): string[] {
    const names = new Set(hallAttachmentNames(input));
    return input.body.images
      .filter((image, index) => names.has(hallUploadName(image, index)))
      .map((image) => image.id);
  }

  /* ---------------------------------------------------------------------- induct */

  /**
   * After a send that may or may not have reached Discord: the id of our card in the hall when it
   * did. Otherwise undefined, and the claim stays `publishing` for the hourly recovery (which
   * checks again once the claim is stale) so a retry cannot post twice.
   */
  async function adoptAfterAmbiguousSend(claim: HallEntry): Promise<string | undefined> {
    try {
      const found = await findPostedCard(claim);
      if (found === undefined) {
        logger.warn(
          `Hall of Fame cannot tell whether the card of ${claim.messageId} was sent, keeping the claim`,
        );
      }
      return found;
    } catch (error) {
      logger.warn(`Hall of Fame could not look for the card of ${claim.messageId}`, error);
      return undefined;
    }
  }

  async function induct(job: HallJob): Promise<void> {
    const { guildId, channelId, messageId } = job;
    const key = keyOf(guildId, messageId);
    const settings = hallSettings(db, guildId);
    const hallChannelId = settings.channelId;
    if (hallChannelId === undefined) return;
    if (isFailing(channelId) || isFailing(hallChannelId)) return;

    let source = await channelInfo(guildId, channelId);
    let hall = await channelInfo(guildId, hallChannelId);
    const allowed = hallAllowedChannels(db, guildId);
    const potId = honeypot(db, guildId).channelId;
    const check = (from: HallChannelInfo, to: HallChannelInfo) =>
      eligibility(
        settings,
        allowed,
        potId,
        from.facts,
        to.facts,
        { bot: false, webhook: false },
        MessageType.Default,
      );

    let before = source && hall ? check(source, hall) : undefined;
    if (before?.ok === false && before.reason === 'audience-mismatch') {
      const pairKey = `${guildId}:${channelId}:${hallChannelId}`;
      let retry = rechecks.get(pairKey);
      if (retry === undefined) {
        const pending = Promise.all([
          channelInfo(guildId, channelId, true),
          channelInfo(guildId, hallChannelId, true),
        ]);
        rechecks.set(pairKey, pending);
        // Keep the limit without retaining snapshots of the channel permissions.
        void pending.then(() => {
          if (rechecks.get(pairKey) === pending) rechecks.set(pairKey, true);
        });
        retry = pending;
      }
      if (retry !== true) {
        [source, hall] = await retry;
        before = source && hall ? check(source, hall) : undefined;
      }
    }
    if (!source || !hall || !before) {
      // Only a refusal is remembered as failing; a passing network error is not worth a notice.
      const gone = !source ? channelId : hallChannelId;
      if (isFailing(gone)) noticeBlocked(job, [`I can't see <#${gone}>.`]);
      return;
    }

    if (!before.ok) {
      if (noticedReasons.includes(before.reason)) {
        noticeBlocked(job, blockedReasons(before.reason, source.facts, hall.facts));
      }
      return;
    }
    if (!source.can.view || !source.can.readHistory) {
      noteFailure(channelId);
      const missing = missingPermissions(source.can, false).join(', ');
      noticeBlocked(job, [`I'm missing ${missing} in <#${channelId}>.`]);
      return;
    }
    if (!hall.can.view || !hall.can.send || !hall.can.attachFiles || !hall.can.readHistory) {
      noteFailure(hallChannelId);
      logger.warn(
        `Hall of Fame channel ${hallChannelId} needs View Channel, Send Messages, Attach Files and Read Message History`,
      );
      const missing = missingPermissions(hall.can, true).join(', ');
      noticeBlocked(job, [`I'm missing ${missing} in <#${hallChannelId}>.`]);
      return;
    }

    let message: HallSourceMessage;
    try {
      message = await discord.fetchMessage(guildId, channelId, messageId);
    } catch (error) {
      const kind = hallErrorKind(error);
      // A deleted message says nothing about the channel.
      if (kind === 'forbidden') {
        noticeBlocked(job, [
          `Discord refused to let me read <#${channelId}>. Check View Channel and Read Message History.`,
        ]);
      }
      if (kind === 'unknown-channel' || kind === 'forbidden') noteFailure(channelId);
      else if (kind === 'other' || kind === 'rejected') {
        logger.warn(`Hall of Fame could not fetch ${messageId}`, error);
      }
      return;
    }

    const after = eligibility(
      settings,
      allowed,
      potId,
      source.facts,
      hall.facts,
      authorFacts(message),
      message.type,
    );
    if (!after.ok) {
      // This message can never qualify (a bot's reaction roles, a system message): stop refetching.
      if (['bot-author', 'webhook-author', 'message-type'].includes(after.reason)) {
        counters.set(key, { remaining: Number.POSITIVE_INFINITY, threshold: settings.threshold });
      }
      return;
    }

    const { threshold } = settings;
    const notEnough = (distinct: number, truncated: boolean) => {
      counters.set(key, {
        remaining: truncated ? 1 : reactionsNeeded(threshold, distinct),
        threshold,
      });
    };
    if (!mightQualify(message.reactions, threshold)) {
      notEnough(normalReactionTotal(message.reactions), false);
      return;
    }
    let tallied: Tallied;
    try {
      tallied = await tallyReactors(message, threshold);
    } catch (error) {
      logger.warn(`Hall of Fame could not count the reactions on ${messageId}`, error);
      return;
    }
    const { tally } = tallied;
    if (!tally.enough(threshold)) {
      notEnough(tally.distinct, tallied.truncated);
      return;
    }

    const claim = claimHallEntry(
      db,
      {
        guildId,
        messageId,
        channelId,
        parentChannelId: source.facts.parentId,
        authorId: message.author.id,
        hallChannelId,
      },
      now(),
    );
    if (claim.kind !== 'claimed') return;
    if (sourceDeleted(channelId, source.facts.parentId)) {
      // The channel went while this induction was under way: its delete event found no row.
      releaseHallClaim(db, guildId, messageId);
      return;
    }

    let input: HallCardInput;
    let post: HallPost;
    try {
      input = await cardInput(message, {
        guildId,
        peak: tally.distinct,
        threshold,
        perEmoji: tally.score().perEmoji,
        channelName: source.name,
      });
      const files = attachImages(input, (await downloadImages(input.body.images)).files);
      post = { card: hallCard(input), files, nonce: messageId.slice(0, 25) };
    } catch (error) {
      // Nothing was sent yet, so the claim can go.
      releaseHallClaim(db, guildId, messageId);
      logger.warn(`Hall of Fame could not post message ${messageId}`, error);
      return;
    }

    let hallMessageId: string;
    try {
      hallMessageId = await discord.sendHall(hallChannelId, post);
    } catch (error) {
      const kind = hallErrorKind(error);
      if (kind === 'forbidden') noteFailure(hallChannelId);
      logger.warn(`Hall of Fame could not post message ${messageId}`, error);
      if (kind === 'forbidden' || kind === 'rejected') {
        noticeBlocked(job, [
          `Discord refused my post in <#${hallChannelId}>. Check View Channel, Send Messages, Attach Files and Read Message History.`,
        ]);
      }
      if (kind === 'forbidden' || kind === 'unknown-channel' || kind === 'rejected') {
        // Discord answered with a refusal: no message exists, so the next reaction may retry.
        releaseHallClaim(db, guildId, messageId);
        return;
      }
      // A timeout, reset or server error: Discord may have created the card. Keep the claim (a
      // second post could be a duplicate) and look for our own card right away.
      const found = await adoptAfterAmbiguousSend(claim.entry);
      if (found === undefined) return;
      hallMessageId = found;
    }

    if (sourceDeleted(channelId, source.facts.parentId)) {
      await discardHallMessage({ hallChannelId, hallMessageId });
      releaseHallClaim(db, guildId, messageId);
      return;
    }

    try {
      const posted = markHallPosted(
        db,
        guildId,
        messageId,
        {
          hallMessageId,
          peakCount: tally.distinct,
          renderedHash: hallRenderHash(input),
          uploadedImages: uploadedImageIds(input),
        },
        now(),
      );
      if (!posted) {
        // Discarded mid-post (the source was deleted): nothing records this message.
        await discardHallMessage({ hallChannelId, hallMessageId });
        return;
      }
    } catch (error) {
      await discardHallMessage({ hallChannelId, hallMessageId });
      releaseHallClaim(db, guildId, messageId);
      logger.warn(`Hall of Fame could not record message ${messageId}`, error);
      return;
    }

    lastSync.set(key, now());
    lastCount.set(key, now());
    breakdowns.set(key, tally.score().perEmoji);
    // Edits and reactions that arrived while this was `publishing` were ignored, so always look
    // again: an unchanged card is not edited, and the count refreshes the peak and breakdown (also
    // when the count stopped early or was cut short) once the reactions' own cooldown has passed.
    debouncer.schedule(
      key,
      { guildId, channelId, messageId, reaction: true, edit: true, refresh: false },
      config.editCooldownMs,
    );
  }

  /* ------------------------------------------------------------------------ sync */

  /** The source is gone: delete the row first, so our own delete event finds nothing to tombstone. */
  async function dropEntry(entry: HallEntry): Promise<void> {
    forget(keyOf(entry.guildId, entry.messageId));
    const removed = deleteHallEntry(db, entry.guildId, entry.messageId);
    if (removed?.status === 'posted') await discardHallMessage(removed);
  }

  async function sync(entry: HallEntry, job: HallJob): Promise<void> {
    const { guildId, messageId } = entry;
    const key = keyOf(guildId, messageId);
    if (entry.hallMessageId === null) return;
    const hallMessageId = entry.hallMessageId;

    // Two kinds of work, each with its own cooldown, deferred and never dropped. Counting the
    // reactors (a REST call per emoji) is for reactions and runs at most every `peakCooldownMs`.
    // An edit alone only redraws the card from the message, with the stored peak and breakdown,
    // at most every `editCooldownMs`, and counts nothing unless the breakdown is not known (after
    // a restart): that one-off count is allowed at once.
    const wantsCount =
      (job.reaction || job.refresh) && hallSettings(db, guildId).channelId !== undefined;
    if (!wantsCount && !job.edit) return;
    const lastCounted = lastCount.get(key);
    const countAt = lastCounted === undefined ? 0 : lastCounted + config.peakCooldownMs;
    const lastRun = lastSync.get(key);
    const editAt = lastRun === undefined ? 0 : lastRun + config.editCooldownMs;
    const known = breakdowns.get(key);
    const countsForEdit = job.edit && known === undefined;
    const recount = (wantsCount && now() >= countAt) || countsForEdit;
    const redraw = !recount && job.edit && now() >= editAt;
    if (!recount && !redraw) {
      const soonest = Math.min(
        wantsCount ? countAt : Number.POSITIVE_INFINITY,
        job.edit ? editAt : Number.POSITIVE_INFINITY,
      );
      debouncer.schedule(key, job, soonest - now());
      return;
    }
    if (redraw && wantsCount) {
      // The edit goes now; the reactions wait for their own cooldown.
      debouncer.schedule(key, { ...job, edit: false }, countAt - now());
    }

    let message: HallSourceMessage;
    try {
      message = await discord.fetchMessage(guildId, entry.channelId, messageId);
    } catch (error) {
      const kind = hallErrorKind(error);
      if (kind === 'unknown-message' || kind === 'unknown-channel') {
        await dropEntry(entry);
      } else if (kind === 'forbidden') {
        noteFailure(entry.channelId);
        logger.debug(`Hall of Fame cannot read ${messageId} any more`);
      } else {
        logger.warn(`Hall of Fame could not refresh ${messageId}`, error);
      }
      return;
    }
    lastSync.set(key, now());
    if (recount) lastCount.set(key, now());

    // The channel may have changed since the induction (made private or age-restricted, no longer
    // allowed, or the hall opened to the public): never copy a later edit out of it. The post
    // stays as is, and follows edits again once the channel is allowed again.
    const source = await channelInfo(guildId, entry.channelId);
    const hall = await channelInfo(guildId, entry.hallChannelId);
    const verdict =
      source && hall
        ? eligibility(
            // The post lives where it was made, even when the hall channel changed since.
            { channelId: entry.hallChannelId },
            hallAllowedChannels(db, guildId),
            honeypot(db, guildId).channelId,
            source.facts,
            hall.facts,
            authorFacts(message),
            message.type,
          )
        : undefined;
    if (!source || !verdict?.ok) {
      logger.debug(
        `Hall of Fame leaves the post of ${messageId} as it is (${verdict && !verdict.ok ? verdict.reason : 'channel unavailable'})`,
      );
      return;
    }

    let tallied: Tallied | undefined;
    if (recount && (countsForEdit || hallSettings(db, guildId).channelId !== undefined)) {
      try {
        tallied = await tallyReactors(message, undefined);
      } catch (error) {
        // A partial count would change the breakdown and hash, so leave the card as it is.
        logger.warn(`Hall of Fame could not count the reactions on ${messageId}`, error);
        return;
      }
    }

    let peak: number;
    let perEmoji: readonly EmojiCount[];
    // Clearing the hall can also race a count that was already awaiting Discord.
    if (tallied && (countsForEdit || hallSettings(db, guildId).channelId !== undefined)) {
      // Peak only ever rises, whatever order syncs finish in.
      const bumped = bumpHallPeak(db, guildId, messageId, tallied.tally.distinct, now());
      if (!bumped?.hallMessageId) return;
      peak = bumped.peakCount;
      perEmoji = tallied.tally.score().perEmoji;
      breakdowns.set(key, perEmoji);
    } else {
      const current = getHallEntry(db, guildId, messageId);
      if (!job.edit || current?.status !== 'posted' || !known) return;
      peak = current.peakCount;
      perEmoji = known;
    }
    const row = getHallEntry(db, guildId, messageId);
    if (row?.status !== 'posted' || !row.hallMessageId) return;

    const input = await cardInput(message, {
      guildId,
      peak,
      threshold: hallSettings(db, guildId).threshold,
      perEmoji,
      channelName: source.name,
    });
    // An unchanged card (an embed that resolved, a reaction that changed nothing) is not edited.
    if (hallRenderHash(input) === row.lastRenderedHash) return;
    const downloaded = await downloadImages(input.body.images);
    // An edit lists exactly the files it carries, so one whose download failed would be dropped
    // from the post. If it was in the card (or it is not known what was), keep the card as it is
    // and try again, a few times per trigger: the next one starts afresh. An image that never made
    // it into the card does not hold anything back.
    const before = hallUploadedImages(row);
    const lost = downloaded.failed.filter((image) => before === undefined || before.has(image.id));
    const files = attachImages(input, downloaded.files);
    const hash = hallRenderHash(input);
    if (lost.length > 0) {
      const attempt = (imageRetries.get(key) ?? 0) + 1;
      if (attempt > config.imageRetryLimit) {
        imageRetries.delete(key);
        logger.warn(
          `Hall of Fame left the card of ${messageId} as it is: ${lost.length} image(s) did not download, will try again at the next change`,
        );
        return;
      }
      imageRetries.set(key, attempt);
      logger.debug(
        `Hall of Fame put off redrawing ${messageId}: ${lost.length} image(s) did not download (attempt ${attempt})`,
      );
      debouncer.schedule(
        key,
        {
          guildId,
          channelId: entry.channelId,
          messageId,
          reaction: false,
          edit: true,
          refresh: false,
        },
        config.editCooldownMs,
      );
      return;
    }
    imageRetries.delete(key);
    if (hash === row.lastRenderedHash) return;

    try {
      await discord.editHall(row.hallChannelId, hallMessageId, { card: hallCard(input), files });
    } catch (error) {
      const kind = hallErrorKind(error);
      if (kind === 'unknown-message') {
        markHallMessagesRemoved(db, [hallMessageId], now());
        forget(key);
      } else if (kind === 'other' || kind === 'rejected') {
        logger.warn(`Hall of Fame could not edit hall message ${hallMessageId}`, error);
      } else {
        logger.debug(`Hall of Fame could not edit hall message ${hallMessageId} (${kind})`);
      }
      return;
    }
    setHallRenderedHash(db, guildId, messageId, hash, now(), uploadedImageIds(input));
  }

  async function processJob(job: HallJob): Promise<void> {
    if (stopped) return;
    const key = keyOf(job.guildId, job.messageId);
    await lock.run(key, async () => {
      if (stopped) return;
      const entry = getHallEntry(db, job.guildId, job.messageId);
      if (!entry) {
        if (job.reaction) await induct(job);
        return;
      }
      // `publishing` belongs to whoever claimed it; `removed` is a tombstone.
      if (entry.status === 'posted') await sync(entry, job);
    });
  }

  /* ---------------------------------------------------------------------- events */

  function onReactionAdd(event: HallReactionAdd): void {
    if (stopped) return;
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
    if (stopped || isFailing(event.channelId)) return;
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
    if (stopped) return;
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
          await dropAbandonedClaim(guildId, messageId);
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
      await lock.run(key, () => dropAbandonedClaim(claim.guildId, claim.messageId));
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

  /* -------------------------------------------------------------------- recovery */

  /** Looks for our own card for this source in the hall channel's recent messages. */
  async function findPostedCard(entry: HallEntry): Promise<string | undefined> {
    const url = jumpUrl(entry);
    let before: string | undefined;
    for (let page = 0; page < config.recoveryScanPages; page++) {
      const recent = await discord.fetchRecent(entry.hallChannelId, before);
      const found = recent.find(
        (message) => message.authorId === discord.botId && message.links.includes(url),
      );
      if (found) return found.id;
      const oldest = recent[recent.length - 1];
      if (recent.length < 100 || !oldest) return undefined;
      before = oldest.id;
    }
    return undefined;
  }

  /**
   * The source of this entry is gone: delete its row and, when it has one, its card. A claim still
   * `publishing` may have a card that Discord created and nothing recorded, so it is looked for
   * first, and when that fails the claim stays: the recovery adopts it and the next sync, finding
   * the source gone, deletes the card. Call it with the message's lock held.
   */
  async function dropAbandonedClaim(guildId: string, messageId: string): Promise<void> {
    const row = getHallEntry(db, guildId, messageId);
    if (row === undefined) return;
    if (row.status === 'posted') {
      deleteHallEntry(db, guildId, messageId);
      await discardHallMessage(row);
      return;
    }
    if (row.status !== 'publishing') return;
    let found: string | undefined;
    try {
      found = await findPostedCard(row);
    } catch (error) {
      logger.warn(
        `Hall of Fame could not look for the card of ${messageId}, keeping the claim`,
        error,
      );
      return;
    }
    releaseHallClaim(db, guildId, messageId);
    if (found !== undefined) {
      await discardHallMessage({ hallChannelId: row.hallChannelId, hallMessageId: found });
    }
  }

  async function recoverClaim(claim: HallEntry, all: boolean) {
    const { guildId, messageId } = claim;
    const key = keyOf(guildId, messageId);
    await lock.run(key, async () => {
      const entry = getHallEntry(db, guildId, messageId);
      if (entry?.status !== 'publishing') return;
      if (!all && entry.createdAt >= now() - config.publishStaleMs) return;
      let found: string | undefined;
      try {
        found = await findPostedCard(entry);
      } catch (error) {
        const kind = hallErrorKind(error);
        if (kind === 'unknown-channel') {
          releaseHallClaim(db, guildId, messageId);
        } else {
          // Cannot tell whether it was sent: keep the claim so a retry cannot double post.
          logger.warn(`Hall of Fame could not look for the card of ${messageId}`, error);
        }
        return;
      }
      if (found === undefined) {
        releaseHallClaim(db, guildId, messageId);
        // Reactions that arrived while it was `publishing` were dropped: look again, and induct
        // the message when it still qualifies.
        debouncer.schedule(key, {
          guildId,
          channelId: entry.channelId,
          messageId,
          reaction: true,
          edit: false,
          refresh: false,
        });
        return;
      }
      const adopted = markHallPosted(
        db,
        guildId,
        messageId,
        { hallMessageId: found, peakCount: 0, renderedHash: '' },
        now(),
      );
      if (adopted) {
        // The real count and a fresh card follow: forget any breakdown, so the edit counts again.
        breakdowns.delete(key);
        debouncer.schedule(key, {
          guildId,
          channelId: entry.channelId,
          messageId,
          reaction: false,
          edit: true,
          refresh: false,
        });
      }
    });
  }

  async function recover(options: { all?: boolean } = {}) {
    const claims = abandonedHallClaims(db, options.all ? now() + 1 : now() - config.publishStaleMs);
    for (const claim of claims) {
      if (stopped) return;
      try {
        await recoverClaim(claim, options.all === true);
      } catch (error) {
        logger.warn(`Hall of Fame recovery of ${claim.messageId} failed`, error);
      }
    }
  }

  return {
    onReactionAdd,
    onReactionChange,
    onMessageUpdate,
    onSourceMessagesDeleted,
    onSourceChannelDeleted,
    onHallMessagesDeleted,
    onHallChannelDeleted,
    recover,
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
      stopped = true;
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
