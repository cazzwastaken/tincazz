import { container } from '@sapphire/framework';
import { AuditLogEvent, SnowflakeUtil } from 'discord.js';
import { and, asc, count, eq, inArray, isNotNull, lt, lte, min } from 'drizzle-orm';
import type { DbOrTx } from '../../db/index.js';
import { moderationCases, moderationTempBans } from '../../db/schema.js';

export type TempBan = typeof moderationTempBans.$inferSelect;

declare module '@sapphire/pieces' {
  interface Container {
    /** The timed ban timer, once started: re-armed after every change to the table. */
    moderationTempBanTimer?: { rearm(): void; stop(): void };
  }
}

/** Wakes the timed ban timer, if it runs, so it sleeps until the new next expiry. */
export function rearmTempBans(): void {
  container.moderationTempBanTimer?.rearm();
}

export function getTempBan(db: DbOrTx, guildId: string, userId: string): TempBan | undefined {
  return db
    .select()
    .from(moderationTempBans)
    .where(and(eq(moderationTempBans.guildId, guildId), eq(moderationTempBans.userId, userId)))
    .get();
}

/** Sets or replaces a user's expiry. */
export function setTempBan(
  db: DbOrTx,
  row: Pick<TempBan, 'guildId' | 'userId' | 'caseId' | 'expiresAt' | 'banReason'>,
): void {
  const values = { ...row, nextAttemptAt: row.expiresAt, blockedAt: null };
  db.insert(moderationTempBans)
    .values(values)
    .onConflictDoUpdate({
      target: [moderationTempBans.guildId, moderationTempBans.userId],
      set: values,
    })
    .run();
  rearmTempBans();
}

/** Removes a user's expiry; with `caseId`, only the one that case set. Returns whether one was. */
export function removeTempBan(
  db: DbOrTx,
  guildId: string,
  userId: string,
  caseId?: number,
): boolean {
  const removed = db
    .delete(moderationTempBans)
    .where(
      and(
        eq(moderationTempBans.guildId, guildId),
        eq(moderationTempBans.userId, userId),
        caseId === undefined ? undefined : eq(moderationTempBans.caseId, caseId),
      ),
    )
    .returning({ userId: moderationTempBans.userId })
    .all();
  if (removed.length > 0) rearmTempBans();
  return removed.length > 0;
}

/**
 * Removes a user's expiry only when the case that set it is older than `before`, so a late event
 * can't forget a ban staff made after it. Returns whether one was removed.
 */
export function removeTempBanSetBefore(
  db: DbOrTx,
  guildId: string,
  userId: string,
  before: number,
): boolean {
  const olderCases = db
    .select({ id: moderationCases.id })
    .from(moderationCases)
    .where(and(eq(moderationCases.guildId, guildId), lt(moderationCases.createdAt, before)));
  const removed = db
    .delete(moderationTempBans)
    .where(
      and(
        eq(moderationTempBans.guildId, guildId),
        eq(moderationTempBans.userId, userId),
        inArray(moderationTempBans.caseId, olderCases),
      ),
    )
    .returning({ userId: moderationTempBans.userId })
    .all();
  if (removed.length > 0) rearmTempBans();
  return removed.length > 0;
}

/** Tries a row again later, unless another case has replaced it meanwhile. */
export function deferTempBan(db: DbOrTx, row: TempBan, at: number): void {
  db.update(moderationTempBans)
    .set({ nextAttemptAt: at })
    .where(
      and(
        eq(moderationTempBans.guildId, row.guildId),
        eq(moderationTempBans.userId, row.userId),
        eq(moderationTempBans.caseId, row.caseId),
      ),
    )
    .run();
}

/**
 * Puts a row off because Discord refused to show the ban. Returns whether this starts a blocked
 * episode for the server (no other row was blocked), so staff are told once, across restarts.
 */
export function blockTempBan(db: DbOrTx, row: TempBan, at: number, now: number): boolean {
  return db.transaction((tx) => {
    const already = tx
      .select({ userId: moderationTempBans.userId })
      .from(moderationTempBans)
      .where(
        and(eq(moderationTempBans.guildId, row.guildId), isNotNull(moderationTempBans.blockedAt)),
      )
      .limit(1)
      .get();
    tx.update(moderationTempBans)
      .set({ nextAttemptAt: at, blockedAt: now })
      .where(
        and(
          eq(moderationTempBans.guildId, row.guildId),
          eq(moderationTempBans.userId, row.userId),
          eq(moderationTempBans.caseId, row.caseId),
        ),
      )
      .run();
    return already === undefined;
  });
}

/** A ban in the server could be read again: its blocked rows are tried at once. */
export function unblockTempBans(db: DbOrTx, guildId: string, now: number): void {
  const changed = db
    .update(moderationTempBans)
    .set({ nextAttemptAt: now, blockedAt: null })
    .where(and(eq(moderationTempBans.guildId, guildId), isNotNull(moderationTempBans.blockedAt)))
    .run();
  if (changed.changes > 0) rearmTempBans();
}

/** The rows due by `now`, the longest waiting first. */
export function dueTempBans(db: DbOrTx, now: number, limit: number): TempBan[] {
  return db
    .select()
    .from(moderationTempBans)
    .where(lte(moderationTempBans.nextAttemptAt, now))
    .orderBy(asc(moderationTempBans.nextAttemptAt))
    .limit(limit)
    .all();
}

/** When the next row is due, across every server; undefined when there is none. */
export function nextTempBanAt(db: DbOrTx): number | undefined {
  const row = db
    .select({ at: min(moderationTempBans.nextAttemptAt) })
    .from(moderationTempBans)
    .get();
  return row?.at ?? undefined;
}

export function countTempBans(db: DbOrTx, guildId: string): number {
  const row = db
    .select({ n: count() })
    .from(moderationTempBans)
    .where(eq(moderationTempBans.guildId, guildId))
    .get();
  return row?.n ?? 0;
}

/** The parts of a raw audit log entry that say who banned or unbanned whom. */
export interface RawBanAudit {
  /** The entry's snowflake, which says when it was made. */
  id: string;
  guild_id?: string;
  action_type: number;
  user_id: string | null;
  target_id: string | null;
}

/**
 * A ban or unban by anyone but this bot takes the user out of Tincazz's hands: their timed ban, if
 * any, is forgotten. Read from raw gateway events, before (and whatever) the mod log budget drops.
 * Only an expiry set before the entry is forgotten: one set after it (the event came late) is a
 * newer decision.
 */
export function onExternalBanAudit(db: DbOrTx, entry: RawBanAudit, botId: string | undefined) {
  const {
    guild_id: guildId,
    action_type: action,
    user_id: executorId,
    target_id: targetId,
  } = entry;
  if (action !== AuditLogEvent.MemberBanAdd && action !== AuditLogEvent.MemberBanRemove) return;
  // This bot's own bans and unbans are its cases; an unknown executor can't be told apart.
  if (!guildId || !targetId || !executorId || !botId || executorId === botId) return;
  let at: number;
  try {
    at = SnowflakeUtil.timestampFrom(entry.id);
  } catch {
    return;
  }
  removeTempBanSetBefore(db, guildId, targetId, at);
}
