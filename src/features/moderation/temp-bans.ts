import { container } from '@sapphire/framework';
import { AuditLogEvent, SnowflakeUtil } from 'discord.js';
import { and, asc, count, eq, isNotNull, lte, min } from 'drizzle-orm';
import type { DbOrTx } from '../../db/index.js';
import { moderationTempBans } from '../../db/schema.js';
import { getCase } from './cases.js';

export type TempBan = typeof moderationTempBans.$inferSelect;

type TempBanKey = Pick<TempBan, 'guildId' | 'userId' | 'caseId'>;
type BanIdentity = Pick<
  TempBan,
  'provenance' | 'auditSince' | 'confirmedAt' | 'banAuditAt' | 'externalAuditAt'
>;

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
  row: TempBanKey & Pick<TempBan, 'expiresAt' | 'banReason'> & Partial<BanIdentity>,
): void {
  const values = {
    provenance: 'legacy' as const,
    auditSince: null,
    confirmedAt: null,
    banAuditAt: null,
    externalAuditAt: null,
    ...row,
    nextAttemptAt: row.expiresAt,
    blockedAt: null,
  };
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

/** For pre-migration rows only, the original case time is the best available audit bound. */
export function tempBanAuditSince(db: DbOrTx, row: TempBan): number | null {
  return row.provenance === 'legacy'
    ? (row.auditSince ?? getCase(db, row.guildId, row.caseId)?.createdAt ?? null)
    : row.auditSince;
}

function updateIdentity(db: DbOrTx, row: TempBanKey, values: Partial<BanIdentity>) {
  db.update(moderationTempBans)
    .set(values)
    .where(
      and(
        eq(moderationTempBans.guildId, row.guildId),
        eq(moderationTempBans.userId, row.userId),
        eq(moderationTempBans.caseId, row.caseId),
      ),
    )
    .run();
}

/** The reservation has no cutoff until the write is about to go out, after the DM. */
export function startTempBanWrite(db: DbOrTx, key: TempBanKey, at: number): void {
  updateIdentity(db, key, { auditSince: at });
}

function forgetWrittenReplacement(db: DbOrTx, row: TempBan, confirmedAt: number): boolean {
  // Discord's audit time can order changes inside the same REST request; otherwise only an
  // external action strictly after the response is known to be later than our write.
  return row.externalAuditAt !== null && row.externalAuditAt > (row.banAuditAt ?? confirmedAt)
    ? removeTempBan(db, row.guildId, row.userId, row.caseId)
    : false;
}

export function confirmTempBanWrite(db: DbOrTx, key: TempBanKey, at: number): void {
  const row = getTempBan(db, key.guildId, key.userId);
  if (row?.caseId !== key.caseId) return;
  // A change delivered before the response can only be ordered by the audit trail.
  if (row.banAuditAt !== null && forgetWrittenReplacement(db, row, at)) return;
  updateIdentity(db, key, { confirmedAt: at });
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
  reason?: string | null;
}

/** Reconciles native ban changes independently of the mod log and its rate budget. */
export function onBanAudit(db: DbOrTx, entry: RawBanAudit, botId: string | undefined) {
  const {
    guild_id: guildId,
    action_type: action,
    user_id: executorId,
    target_id: targetId,
  } = entry;
  if (action !== AuditLogEvent.MemberBanAdd && action !== AuditLogEvent.MemberBanRemove) return;
  if (!guildId || !targetId || !executorId || !botId) return;
  const row = getTempBan(db, guildId, targetId);
  if (!row) return;
  const since = tempBanAuditSince(db, row);
  if (since === null) return;
  let at: number;
  try {
    at = SnowflakeUtil.timestampFrom(entry.id);
  } catch {
    return;
  }
  if (row.provenance !== 'written') {
    if (executorId !== botId && at > since) removeTempBan(db, guildId, targetId, row.caseId);
    return;
  }
  if (at < since) return;
  if (executorId === botId) {
    if (
      action !== AuditLogEvent.MemberBanAdd ||
      entry.reason !== row.banReason ||
      (row.banAuditAt !== null && at <= row.banAuditAt)
    )
      return;
    row.banAuditAt = at;
    if (row.confirmedAt !== null && forgetWrittenReplacement(db, row, row.confirmedAt)) return;
    updateIdentity(db, row, { banAuditAt: at });
  } else if (row.externalAuditAt === null || at > row.externalAuditAt) {
    row.externalAuditAt = at;
    if (row.confirmedAt !== null && forgetWrittenReplacement(db, row, row.confirmedAt)) return;
    updateIdentity(db, row, { externalAuditAt: at });
  }
}
