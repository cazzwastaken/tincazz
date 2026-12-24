/** Claims left `publishing`: finding their card again, adopting it or releasing the claim. */
import { jumpUrl } from './cards.js';
import { hallOfFame as config } from './config.js';
import { hallErrorKind } from './port.js';
import { type HallState, keyOf } from './runner-state.js';
import {
  abandonedHallClaims,
  deleteHallEntry,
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
 * The source of this entry is gone: delete its row and, when it has one, its card. A claim still
 * `publishing` may have a card that Discord created and nothing recorded, so it is looked for
 * first, and when that fails the claim stays: the recovery adopts it and the next sync, finding
 * the source gone, deletes the card. Call it with the message's lock held.
 */
export async function dropAbandonedClaim(
  state: HallState,
  guildId: string,
  messageId: string,
): Promise<void> {
  const { db, logger, discardHallMessage } = state;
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
    found = await findPostedCard(state, row);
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
}
