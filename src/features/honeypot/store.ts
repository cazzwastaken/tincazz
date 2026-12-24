import { and, eq, isNotNull, ne, sql } from 'drizzle-orm';
import type { DbOrTx } from '../../db/index.js';
import { guildSettings, type HoneypotRotation } from '../../db/schema.js';
import { cachedGuildSettings } from '../settings/cache.js';

export interface HoneypotState {
  channelId?: string;
  messageId?: string;
  kicks: number;
  /** When the honeypot last softbanned someone. */
  lastCaughtAt?: number;
}

export interface HoneypotNaming {
  rotation: HoneypotRotation;
  /** When the bot last asked Discord to rename the channel. */
  renamedAt?: number;
  /** A refused rotation rename was alerted; no new alert until a rename works. */
  blocked: boolean;
}

/** Read on every message (the listener and the chat reward), so from the cached row. */
export function honeypot(db: DbOrTx, guildId: string): HoneypotState {
  const row = cachedGuildSettings(db, guildId);
  return {
    channelId: row?.honeypotChannelId ?? undefined,
    messageId: row?.honeypotMessageId ?? undefined,
    kicks: row?.honeypotKicks ?? 0,
    lastCaughtAt: row?.honeypotLastCaughtAt ?? undefined,
  };
}

export function honeypotNaming(db: DbOrTx, guildId: string): HoneypotNaming {
  const row = db
    .select({
      rotation: guildSettings.honeypotRotation,
      renamedAt: guildSettings.honeypotRenamedAt,
      blocked: guildSettings.honeypotRotationBlocked,
    })
    .from(guildSettings)
    .where(eq(guildSettings.guildId, guildId))
    .get();
  return {
    rotation: row?.rotation ?? 'off',
    renamedAt: row?.renamedAt ?? undefined,
    blocked: row?.blocked ?? false,
  };
}

/** Sets the rotation and clears the blocked flag, so a new refusal alerts again; returns the old one. */
export function setHoneypotRotation(
  db: DbOrTx,
  guildId: string,
  rotation: HoneypotRotation,
  now: number,
): HoneypotRotation {
  const previous = honeypotNaming(db, guildId).rotation;
  db.insert(guildSettings)
    .values({ guildId, honeypotRotation: rotation, honeypotRotationBlocked: false, updatedAt: now })
    .onConflictDoUpdate({
      target: guildSettings.guildId,
      set: { honeypotRotation: rotation, honeypotRotationBlocked: false, updatedAt: now },
    })
    .run();
  return previous;
}

/**
 * Claims a rename: records `now` as the rename time unless the bot renamed the channel less than
 * `cooldownMs` ago. Returns the time of that earlier rename when it refuses. Written before the
 * request, so a slow or failed rename is never retried within the cooldown.
 */
export function claimHoneypotRename(
  db: DbOrTx,
  guildId: string,
  now: number,
  cooldownMs: number,
): { claimed: true; previous?: number } | { claimed: false; renamedAt: number } {
  const { renamedAt } = honeypotNaming(db, guildId);
  if (renamedAt !== undefined && now - renamedAt < cooldownMs && now >= renamedAt) {
    return { claimed: false, renamedAt };
  }
  db.update(guildSettings)
    .set({ honeypotRenamedAt: now, updatedAt: now })
    .where(eq(guildSettings.guildId, guildId))
    .run();
  return { claimed: true, previous: renamedAt };
}

/** Gives back a claim Discord definitely refused (rate limited), unless a newer one replaced it. */
export function releaseHoneypotRename(
  db: DbOrTx,
  guildId: string,
  claimedAt: number,
  previous: number | undefined,
): void {
  db.update(guildSettings)
    .set({ honeypotRenamedAt: previous ?? null })
    .where(and(eq(guildSettings.guildId, guildId), eq(guildSettings.honeypotRenamedAt, claimedAt)))
    .run();
}

/** Records whether a refused rotation rename has been alerted; returns whether it changed. */
export function setHoneypotRotationBlocked(
  db: DbOrTx,
  guildId: string,
  blocked: boolean,
  now: number,
): boolean {
  const result = db
    .update(guildSettings)
    .set({ honeypotRotationBlocked: blocked, updatedAt: now })
    .where(
      and(eq(guildSettings.guildId, guildId), ne(guildSettings.honeypotRotationBlocked, blocked)),
    )
    .run();
  return result.changes > 0;
}

/** Guilds whose honeypot channel name rotates, with their state. */
export function honeypotRotatingGuilds(
  db: DbOrTx,
): { guildId: string; channelId: string; rotation: HoneypotRotation; renamedAt?: number }[] {
  return db
    .select({
      guildId: guildSettings.guildId,
      channelId: guildSettings.honeypotChannelId,
      rotation: guildSettings.honeypotRotation,
      renamedAt: guildSettings.honeypotRenamedAt,
    })
    .from(guildSettings)
    .where(
      and(ne(guildSettings.honeypotRotation, 'off'), isNotNull(guildSettings.honeypotChannelId)),
    )
    .all()
    .flatMap(({ guildId, channelId, rotation, renamedAt }) =>
      channelId === null
        ? []
        : [{ guildId, channelId, rotation, renamedAt: renamedAt ?? undefined }],
    );
}

/**
 * A name rotation was approved for one channel by staff who could rename it, so a move, a clear or
 * a deleted channel turns it off rather than carrying it to a channel nobody approved.
 */
const rotationOff = { honeypotRotation: 'off', honeypotRotationBlocked: false } as const;

function writeHoneypot(
  db: DbOrTx,
  guildId: string,
  channelId: string | null,
  messageId: string | null,
  now: number,
  previousChannelId: string | undefined,
): void {
  const naming = channelId === (previousChannelId ?? null) ? {} : rotationOff;
  const values = { honeypotChannelId: channelId, honeypotMessageId: messageId, ...naming };
  db.insert(guildSettings)
    .values({ guildId, ...values, updatedAt: now })
    .onConflictDoUpdate({ target: guildSettings.guildId, set: { ...values, updatedAt: now } })
    .run();
}

/** Sets channel + card ID (kicks untouched, rotation off on a move); returns the previous state. */
export function setHoneypot(
  db: DbOrTx,
  guildId: string,
  channelId: string,
  messageId: string,
  now: number,
): HoneypotState {
  const previous = honeypot(db, guildId);
  writeHoneypot(db, guildId, channelId, messageId, now, previous.channelId);
  return previous;
}

/** Stores a re-posted card ID only while the stored channel is still `channelId`. */
export function setHoneypotMessage(
  db: DbOrTx,
  guildId: string,
  channelId: string,
  messageId: string,
  now: number,
): boolean {
  const result = db
    .update(guildSettings)
    .set({ honeypotMessageId: messageId, updatedAt: now })
    .where(and(eq(guildSettings.guildId, guildId), eq(guildSettings.honeypotChannelId, channelId)))
    .run();
  return result.changes > 0;
}

/** Nulls channel and message and turns rotation off (kicks kept); returns the previous state. */
export function clearHoneypot(db: DbOrTx, guildId: string, now: number): HoneypotState {
  const previous = honeypot(db, guildId);
  writeHoneypot(db, guildId, null, null, now, previous.channelId);
  return previous;
}

/** Atomic `honeypot_kicks = honeypot_kicks + 1` upsert that stamps the catch; returns the new total. */
export function incrementKicks(db: DbOrTx, guildId: string, now: number): number {
  const row = db
    .insert(guildSettings)
    .values({ guildId, honeypotKicks: 1, honeypotLastCaughtAt: now, updatedAt: now })
    .onConflictDoUpdate({
      target: guildSettings.guildId,
      set: {
        honeypotKicks: sql`${guildSettings.honeypotKicks} + 1`,
        honeypotLastCaughtAt: now,
        updatedAt: now,
      },
    })
    .returning({ kicks: guildSettings.honeypotKicks })
    .get();
  return row.kicks;
}

/** Clears a deleted channel from every guild; returns the guild IDs it was the honeypot of. */
export function clearHoneypotChannelEverywhere(
  db: DbOrTx,
  channelId: string,
  now: number,
): string[] {
  return db
    .update(guildSettings)
    .set({ honeypotChannelId: null, honeypotMessageId: null, ...rotationOff, updatedAt: now })
    .where(eq(guildSettings.honeypotChannelId, channelId))
    .returning({ guildId: guildSettings.guildId })
    .all()
    .map((row) => row.guildId);
}

export function isHoneypotChannel(db: DbOrTx, guildId: string, channelId: string): boolean {
  return honeypot(db, guildId).channelId === channelId;
}

export function honeypotGuilds(db: DbOrTx): { guildId: string; channelId: string }[] {
  return db
    .select({ guildId: guildSettings.guildId, channelId: guildSettings.honeypotChannelId })
    .from(guildSettings)
    .all()
    .flatMap((row) =>
      row.channelId === null ? [] : [{ guildId: row.guildId, channelId: row.channelId }],
    );
}
