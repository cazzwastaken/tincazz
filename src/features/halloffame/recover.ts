/**
 * What an earlier run or a failed request left: claims still `publishing` (finding their card
 * again, adopting it or releasing the claim) and cards still to delete.
 */
import { jumpUrl } from './cards.js';
import { hallOfFame as config } from './config.js';
import { type HallErrorKind, hallErrorKind } from './port.js';
import { type HallState, keyOf } from './runner-state.js';
import {
  abandonedHallClaims,
  beginHallDelete,
  deleteHallTombstone,
  deletingHallEntries,
  finishHallDelete,
  getHallEntry,
  type HallEntry,
  markHallPosted,
  releaseHallClaim,
} from './store.js';

/** Looks for our own card for this source in the hall channel's recent messages. */
export async function findPostedCard(
  state: HallState,
  entry: HallEntry,
): Promise<string | undefined> {
  const { discord } = state;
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
 * Deletes the card of a `deleting` entry, and its row once the card is gone. Otherwise the row
 * stays for the recovery and what went wrong is returned.
 */
export async function deleteHallCard(
  state: HallState,
  entry: HallEntry,
): Promise<HallErrorKind | undefined> {
  const { db, discord, logger } = state;
  if (entry.hallMessageId !== null) {
    try {
      await discord.deleteHall(entry.hallChannelId, entry.hallMessageId);
    } catch (error) {
      const kind = hallErrorKind(error);
      if (kind !== 'unknown-message' && kind !== 'unknown-channel') {
        logger.warn(
          `Hall of Fame could not delete hall message ${entry.hallMessageId}, will try again`,
          error,
        );
        return kind;
      }
    }
  }
  finishHallDelete(db, entry.guildId, entry.messageId);
  return undefined;
}

/**
 * The source of this entry is gone: delete its card, if it has one, and its row. A claim still
 * `publishing` may have a card that Discord created and nothing recorded, so it is looked for
 * first, and when that fails the claim stays: the recovery adopts it and the next sync, finding
 * the source gone, deletes the card. Call it with the message's lock held.
 */
export async function dropHallEntry(
  state: HallState,
  guildId: string,
  messageId: string,
): Promise<void> {
  const { db, logger, now, forget } = state;
  forget(keyOf(guildId, messageId));
  const row = getHallEntry(db, guildId, messageId);
  if (row?.status === 'posted') {
    const deleting = beginHallDelete(db, guildId, messageId, now());
    if (deleting) await deleteHallCard(state, deleting);
    return;
  }
  if (row?.status === 'removed') deleteHallTombstone(db, guildId, messageId);
  if (row?.status !== 'publishing') return;
  let found: string | undefined;
  try {
    found = await findPostedCard(state, row);
  } catch (error) {
    logger.warn(
      `Hall of Fame could not look for the card of ${messageId}, keeping the claim`,
      error,
    );
    return;
  }
  if (found === undefined) {
    releaseHallClaim(db, guildId, messageId);
    return;
  }
  const deleting = beginHallDelete(db, guildId, messageId, now(), found);
  if (deleting) await deleteHallCard(state, deleting);
}

/**
 * Tries the deletes that failed again. A hall channel that refuses one is not asked about its
 * other cards in this run. A refusal is final after `deleteRetryMs`; other errors never are.
 */
async function retryDeletes(state: HallState) {
  const { db, logger, now, lock } = state;
  const refusing = new Set<string>();
  for (const { guildId, messageId } of deletingHallEntries(db)) {
    if (state.stopped) return;
    await lock.run(keyOf(guildId, messageId), async () => {
      const entry = getHallEntry(db, guildId, messageId);
      if (entry?.status !== 'deleting') return;
      if (!refusing.has(entry.hallChannelId)) {
        const kind = await deleteHallCard(state, entry);
        if (kind === 'forbidden') refusing.add(entry.hallChannelId);
        else if (kind !== 'rejected') return;
      }
      if (entry.updatedAt > now() - config.deleteRetryMs) return;
      finishHallDelete(db, guildId, messageId);
      logger.warn(
        `Hall of Fame gave up deleting hall message ${entry.hallMessageId} in channel ${entry.hallChannelId}: Discord keeps refusing`,
      );
    });
  }
}

async function recoverClaim(state: HallState, claim: HallEntry, all: boolean) {
  const { db, logger, now, lock, debouncer, breakdowns } = state;
  const { guildId, messageId } = claim;
  const key = keyOf(guildId, messageId);
  await lock.run(key, async () => {
    const entry = getHallEntry(db, guildId, messageId);
    if (entry?.status !== 'publishing') return;
    if (!all && entry.createdAt >= now() - config.publishStaleMs) return;
    let found: string | undefined;
    try {
      found = await findPostedCard(state, entry);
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

export async function recover(state: HallState, options: { all?: boolean } = {}) {
  const { db, logger, now } = state;
  const claims = abandonedHallClaims(db, options.all ? now() + 1 : now() - config.publishStaleMs);
  for (const claim of claims) {
    if (state.stopped) return;
    try {
      await recoverClaim(state, claim, options.all === true);
    } catch (error) {
      logger.warn(`Hall of Fame recovery of ${claim.messageId} failed`, error);
    }
  }
  await retryDeletes(state);
}
