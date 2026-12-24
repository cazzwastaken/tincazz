/** Sync: a posted card follows its source message's edits and its peak of reactions. */
import { honeypot } from '../honeypot/store.js';
import { hallCard, hallRenderHash } from './cards.js';
import { hallOfFame as config } from './config.js';
import { eligibility } from './eligibility.js';
import { type HallSourceMessage, hallErrorKind } from './port.js';
import {
  attachImages,
  cardInput,
  downloadImages,
  type Tallied,
  tallyReactors,
  uploadedImageIds,
} from './runner-cards.js';
import { type HallJob, type HallState, keyOf } from './runner-state.js';
import type { EmojiCount } from './score.js';
import {
  bumpHallPeak,
  deleteHallEntry,
  getHallEntry,
  type HallEntry,
  hallAllowedChannels,
  hallSettings,
  hallUploadedImages,
  markHallMessagesRemoved,
  setHallRenderedHash,
} from './store.js';

/** The source is gone: delete the row first, so our own delete event finds nothing to tombstone. */
async function dropEntry(state: HallState, entry: HallEntry): Promise<void> {
  const { db, forget, discardHallMessage } = state;
  forget(keyOf(entry.guildId, entry.messageId));
  const removed = deleteHallEntry(db, entry.guildId, entry.messageId);
  if (removed?.status === 'posted') await discardHallMessage(removed);
}

/** Refreshes the card of a posted entry after a reaction or an edit. Call it with the lock held. */
export async function sync(state: HallState, entry: HallEntry, job: HallJob): Promise<void> {
  const {
    db,
    discord,
    logger,
    now,
    debouncer,
    lastSync,
    lastCount,
    breakdowns,
    imageRetries,
    noteFailure,
    authorFacts,
    forget,
    channelInfo,
  } = state;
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
      await dropEntry(state, entry);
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
      tallied = await tallyReactors(discord, message, undefined);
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

  const input = await cardInput(discord, message, {
    guildId,
    peak,
    threshold: hallSettings(db, guildId).threshold,
    perEmoji,
    channelName: source.name,
  });
  // An unchanged card (an embed that resolved, a reaction that changed nothing) is not edited.
  if (hallRenderHash(input) === row.lastRenderedHash) return;
  const downloaded = await downloadImages(discord, input.body.images);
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
