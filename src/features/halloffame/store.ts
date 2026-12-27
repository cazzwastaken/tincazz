import { and, asc, eq, inArray, lt, or, sql } from 'drizzle-orm';
import type { DbOrTx } from '../../db/index.js';
import {
  guildHallAllowedChannels,
  guildSettings,
  type HallStatus,
  hallOfFameEntries,
} from '../../db/schema.js';
import { cachedGuildSettings } from '../settings/cache.js';
import { hallOfFame as config } from './config.js';

export type HallEntry = typeof hallOfFameEntries.$inferSelect;

export interface HallSettings {
  channelId: string | undefined;
  threshold: number;
}

/** Read on every reaction in every server, so from the cached row. */
export function hallSettings(db: DbOrTx, guildId: string): HallSettings {
  const row = cachedGuildSettings(db, guildId);
  return {
    channelId: row?.hallChannelId ?? undefined,
    threshold: row?.hallThreshold ?? config.defaultThreshold,
  };
}

/** Sets (or, with null, clears) the hall channel and returns the previous settings. */
export function setHallChannel(
  db: DbOrTx,
  guildId: string,
  channelId: string | null,
  now: number,
): HallSettings {
  const previous = hallSettings(db, guildId);
  db.insert(guildSettings)
    .values({ guildId, hallChannelId: channelId, updatedAt: now })
    .onConflictDoUpdate({
      target: guildSettings.guildId,
      set: { hallChannelId: channelId, updatedAt: now },
    })
    .run();
  return previous;
}

/** Sets the threshold (the caller validates the range) and returns the previous settings. */
export function setHallThreshold(
  db: DbOrTx,
  guildId: string,
  threshold: number,
  now: number,
): HallSettings {
  const previous = hallSettings(db, guildId);
  db.insert(guildSettings)
    .values({ guildId, hallThreshold: threshold, updatedAt: now })
    .onConflictDoUpdate({
      target: guildSettings.guildId,
      set: { hallThreshold: threshold, updatedAt: now },
    })
    .run();
  return previous;
}

/** Clears a deleted channel as the hall channel of every guild and returns those guilds. */
export function clearHallChannelEverywhere(db: DbOrTx, channelId: string, now: number): string[] {
  return db
    .update(guildSettings)
    .set({ hallChannelId: null, updatedAt: now })
    .where(eq(guildSettings.hallChannelId, channelId))
    .returning({ guildId: guildSettings.guildId })
    .all()
    .map((row) => row.guildId);
}

/** The channels and categories messages can be inducted from, oldest first. Empty: none. */
export function hallAllowedChannels(db: DbOrTx, guildId: string): string[] {
  return db
    .select({ channelId: guildHallAllowedChannels.channelId })
    .from(guildHallAllowedChannels)
    .where(eq(guildHallAllowedChannels.guildId, guildId))
    .orderBy(asc(guildHallAllowedChannels.createdAt), asc(guildHallAllowedChannels.channelId))
    .all()
    .map((row) => row.channelId);
}

export function addHallAllowed(
  db: DbOrTx,
  guildId: string,
  channelId: string,
  now: number,
): 'added' | 'exists' | 'full' {
  const current = hallAllowedChannels(db, guildId);
  if (current.includes(channelId)) return 'exists';
  if (current.length >= config.maxAllowedChannels) return 'full';
  db.insert(guildHallAllowedChannels).values({ guildId, channelId, createdAt: now }).run();
  return 'added';
}

export function removeHallAllowed(db: DbOrTx, guildId: string, channelId: string): boolean {
  const result = db
    .delete(guildHallAllowedChannels)
    .where(
      and(
        eq(guildHallAllowedChannels.guildId, guildId),
        eq(guildHallAllowedChannels.channelId, channelId),
      ),
    )
    .run();
  return result.changes > 0;
}

/** Removes a deleted channel or category from every allow list and returns the guilds it was in. */
export function removeAllowedEverywhere(db: DbOrTx, channelId: string): string[] {
  return db
    .delete(guildHallAllowedChannels)
    .where(eq(guildHallAllowedChannels.channelId, channelId))
    .returning({ guildId: guildHallAllowedChannels.guildId })
    .all()
    .map((row) => row.guildId);
}

export interface HallClaim {
  guildId: string;
  /** The source message. */
  messageId: string;
  channelId: string;
  /** The parent channel when the message is in a thread. */
  parentChannelId?: string | undefined;
  authorId: string;
  hallChannelId: string;
}

export type ClaimResult =
  { kind: 'claimed'; entry: HallEntry } | { kind: 'existing'; entry: HallEntry };

export function getHallEntry(
  db: DbOrTx,
  guildId: string,
  messageId: string,
): HallEntry | undefined {
  return db
    .select()
    .from(hallOfFameEntries)
    .where(and(eq(hallOfFameEntries.guildId, guildId), eq(hallOfFameEntries.messageId, messageId)))
    .get();
}

export function getHallEntryByHallMessage(
  db: DbOrTx,
  guildId: string,
  hallMessageId: string,
): HallEntry | undefined {
  return db
    .select()
    .from(hallOfFameEntries)
    .where(
      and(
        eq(hallOfFameEntries.guildId, guildId),
        eq(hallOfFameEntries.hallMessageId, hallMessageId),
      ),
    )
    .get();
}

/**
 * Reserves the one hall post a message may have, before anything is sent. Only one caller ever
 * gets `claimed`; everyone else sees the existing row (a `publishing` claim, a `posted` entry or
 * a `removed` tombstone) and must not post.
 */
export function claimHallEntry(db: DbOrTx, claim: HallClaim, now: number): ClaimResult {
  const inserted = db
    .insert(hallOfFameEntries)
    .values({ ...claim, status: 'publishing', peakCount: 0, createdAt: now, updatedAt: now })
    .onConflictDoNothing()
    .run();
  const entry = getHallEntry(db, claim.guildId, claim.messageId);
  if (!entry) throw new Error('Hall of Fame claim vanished');
  return { kind: inserted.changes > 0 ? 'claimed' : 'existing', entry };
}

/**
 * Records the hall message of a claim that is still `publishing` and marks it posted. Undefined
 * means the claim is gone (the source was deleted mid-post, or recovery released it): the caller
 * owns an unrecorded hall message and must delete it.
 */
export function markHallPosted(
  db: DbOrTx,
  guildId: string,
  messageId: string,
  details: {
    hallMessageId: string;
    peakCount: number;
    renderedHash: string;
    /** Ids of the source images uploaded with the card; leave out when not known. */
    uploadedImages?: readonly string[] | undefined;
  },
  now: number,
): HallEntry | undefined {
  return db
    .update(hallOfFameEntries)
    .set({
      status: 'posted',
      hallMessageId: details.hallMessageId,
      peakCount: sql`max(${hallOfFameEntries.peakCount}, ${details.peakCount})`,
      lastRenderedHash: details.renderedHash,
      uploadedImages: details.uploadedImages ? JSON.stringify(details.uploadedImages) : null,
      updatedAt: now,
    })
    .where(
      and(
        eq(hallOfFameEntries.guildId, guildId),
        eq(hallOfFameEntries.messageId, messageId),
        eq(hallOfFameEntries.status, 'publishing'),
      ),
    )
    .returning()
    .get();
}

/** Drops a claim whose send failed (or was recovered as never sent) so the message can retry. */
export function releaseHallClaim(db: DbOrTx, guildId: string, messageId: string): boolean {
  const result = db
    .delete(hallOfFameEntries)
    .where(
      and(
        eq(hallOfFameEntries.guildId, guildId),
        eq(hallOfFameEntries.messageId, messageId),
        eq(hallOfFameEntries.status, 'publishing'),
      ),
    )
    .run();
  return result.changes > 0;
}

/**
 * Raises the peak of a posted entry to `count` (never lowers it) and returns the row as it is
 * now, which is what the card must render. Undefined when the entry is not posted.
 */
export function bumpHallPeak(
  db: DbOrTx,
  guildId: string,
  messageId: string,
  count: number,
  now: number,
): HallEntry | undefined {
  return db
    .update(hallOfFameEntries)
    .set({ peakCount: sql`max(${hallOfFameEntries.peakCount}, ${count})`, updatedAt: now })
    .where(
      and(
        eq(hallOfFameEntries.guildId, guildId),
        eq(hallOfFameEntries.messageId, messageId),
        eq(hallOfFameEntries.status, 'posted'),
      ),
    )
    .returning()
    .get();
}

/** The ids of the images the card of `entry` was drawn with as uploads; undefined when unknown. */
export function hallUploadedImages(
  entry: Pick<HallEntry, 'uploadedImages'>,
): Set<string> | undefined {
  if (entry.uploadedImages === null) return undefined;
  try {
    const parsed: unknown = JSON.parse(entry.uploadedImages);
    if (!Array.isArray(parsed)) return undefined;
    return new Set(parsed.filter((id): id is string => typeof id === 'string'));
  } catch {
    return undefined;
  }
}

/** Records what the card now shows: its hash and, when given, the images it uploaded. */
export function setHallRenderedHash(
  db: DbOrTx,
  guildId: string,
  messageId: string,
  renderedHash: string,
  now: number,
  uploadedImages?: readonly string[],
): boolean {
  const result = db
    .update(hallOfFameEntries)
    .set({
      lastRenderedHash: renderedHash,
      ...(uploadedImages ? { uploadedImages: JSON.stringify(uploadedImages) } : {}),
      updatedAt: now,
    })
    .where(
      and(
        eq(hallOfFameEntries.guildId, guildId),
        eq(hallOfFameEntries.messageId, messageId),
        eq(hallOfFameEntries.status, 'posted'),
      ),
    )
    .run();
  return result.changes > 0;
}

/**
 * Turns posted entries whose hall message was deleted into tombstones, so the source is never
 * posted again, and returns them. Entries being deleted (the source went away) are not found.
 */
export function markHallMessagesRemoved(
  db: DbOrTx,
  hallMessageIds: string[],
  now: number,
): HallEntry[] {
  if (hallMessageIds.length === 0) return [];
  return db
    .update(hallOfFameEntries)
    .set({ status: 'removed', updatedAt: now })
    .where(
      and(
        inArray(hallOfFameEntries.hallMessageId, hallMessageIds),
        eq(hallOfFameEntries.status, 'posted'),
      ),
    )
    .returning()
    .all();
}

const isEntry = (guildId: string, messageId: string, status: HallStatus) =>
  and(
    eq(hallOfFameEntries.guildId, guildId),
    eq(hallOfFameEntries.messageId, messageId),
    eq(hallOfFameEntries.status, status),
  );

/**
 * Marks the entry of a deleted source message `deleting` and returns it: a posted one, or with
 * `foundCard` a claim still `publishing` whose card was found. Do it before deleting the hall
 * message, so that message's own delete event makes no tombstone and a delete that fails is tried
 * again ({@link deletingHallEntries}). `updatedAt` stays the time of this call.
 */
export function beginHallDelete(
  db: DbOrTx,
  guildId: string,
  messageId: string,
  now: number,
  foundCard?: string,
): HallEntry | undefined {
  return db
    .update(hallOfFameEntries)
    .set({
      status: 'deleting',
      updatedAt: now,
      ...(foundCard === undefined ? {} : { hallMessageId: foundCard }),
    })
    .where(isEntry(guildId, messageId, foundCard === undefined ? 'posted' : 'publishing'))
    .returning()
    .get();
}

/** Drops an entry whose hall message is gone, or given up on. */
export function finishHallDelete(db: DbOrTx, guildId: string, messageId: string): void {
  db.delete(hallOfFameEntries)
    .where(isEntry(guildId, messageId, 'deleting'))
    .run();
}

/** Same for hall messages Discord says were deleted. */
export function finishHallDeletes(db: DbOrTx, hallMessageIds: string[]): void {
  if (hallMessageIds.length === 0) return;
  db.delete(hallOfFameEntries)
    .where(
      and(
        inArray(hallOfFameEntries.hallMessageId, hallMessageIds),
        eq(hallOfFameEntries.status, 'deleting'),
      ),
    )
    .run();
}

/** Entries whose hall message still has to be deleted, oldest first. */
export function deletingHallEntries(db: DbOrTx): HallEntry[] {
  return db
    .select()
    .from(hallOfFameEntries)
    .where(eq(hallOfFameEntries.status, 'deleting'))
    .orderBy(asc(hallOfFameEntries.updatedAt))
    .all();
}

/** Deletes the tombstone of a deleted source message, which can never be posted again anyway. */
export function deleteHallTombstone(db: DbOrTx, guildId: string, messageId: string): void {
  db.delete(hallOfFameEntries)
    .where(isEntry(guildId, messageId, 'removed'))
    .run();
}

const inSourceChannel = (channelId: string) =>
  or(eq(hallOfFameEntries.channelId, channelId), eq(hallOfFameEntries.parentChannelId, channelId));

/**
 * {@link beginHallDelete} for every posted entry of a deleted source channel or thread, whose
 * tombstones are deleted. Deleting a channel or forum sends no delete event for its threads, so
 * entries from its threads go with it. Claims still `publishing` stay (see
 * {@link publishingHallEntriesBySourceChannel}).
 */
export function beginHallDeletesBySourceChannel(
  db: DbOrTx,
  channelId: string,
  now: number,
): HallEntry[] {
  db.delete(hallOfFameEntries)
    .where(and(inSourceChannel(channelId), eq(hallOfFameEntries.status, 'removed')))
    .run();
  return db
    .update(hallOfFameEntries)
    .set({ status: 'deleting', updatedAt: now })
    .where(and(inSourceChannel(channelId), eq(hallOfFameEntries.status, 'posted')))
    .returning()
    .all();
}

/** The claims of a source channel or thread that are still `publishing`. */
export function publishingHallEntriesBySourceChannel(db: DbOrTx, channelId: string): HallEntry[] {
  return db
    .select()
    .from(hallOfFameEntries)
    .where(
      and(
        inSourceChannel(channelId),
        eq(hallOfFameEntries.status, 'publishing' satisfies HallStatus),
      ),
    )
    .all();
}

/** Deletes the entries that live in a deleted hall channel; their messages went with it. */
export function deleteHallEntriesByHallChannel(db: DbOrTx, hallChannelId: string): HallEntry[] {
  return db
    .delete(hallOfFameEntries)
    .where(eq(hallOfFameEntries.hallChannelId, hallChannelId))
    .returning()
    .all();
}

/**
 * Claims still `publishing` that were made before `olderThan`: a crash or a failed cleanup left
 * them. The runner looks for the hall message in the hall channel before it releases one, so a
 * message that was sent but never recorded is adopted instead of posted twice.
 */
export function abandonedHallClaims(db: DbOrTx, olderThan: number): HallEntry[] {
  return db
    .select()
    .from(hallOfFameEntries)
    .where(
      and(
        eq(hallOfFameEntries.status, 'publishing' satisfies HallStatus),
        lt(hallOfFameEntries.createdAt, olderThan),
      ),
    )
    .orderBy(asc(hallOfFameEntries.createdAt))
    .all();
}
