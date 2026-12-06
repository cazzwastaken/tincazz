import { container } from '@sapphire/framework';
import { AuditLogEvent, SnowflakeUtil } from 'discord.js';
import { and, asc, count, eq, isNotNull, lte, min } from 'drizzle-orm';
import type { DbOrTx } from '../../db/index.js';
import { moderationTempBans } from '../../db/schema.js';
import { getCase } from './cases.js';

export type TempBan = typeof moderationTempBans.$inferSelect;

export type TempBanKey = Pick<TempBan, 'guildId' | 'userId' | 'caseId'>;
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

/** Pre-migration timestamps still help clean up rows but are not proof for an automatic unban. */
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

/** Marks the write as attempted, after the DM. This uses the host clock, not Discord's. */
export function startTempBanWrite(db: DbOrTx, key: TempBanKey, at: number): void {
  updateIdentity(db, key, { auditSince: at });
}

function forgetWrittenReplacement(db: DbOrTx, row: TempBan): boolean {
  // Only order Discord events against each other. The host clock can be ahead or behind.
  return (
    row.banAuditAt !== null &&
    row.externalAuditAt !== null &&
    row.externalAuditAt > row.banAuditAt &&
    removeTempBan(db, row.guildId, row.userId, row.caseId)
  );
}

/** Records Discord's successful response; returns true if a proven replacement canceled expiry. */
export function confirmTempBanWrite(db: DbOrTx, key: TempBanKey, at: number): boolean {
  const row = getTempBan(db, key.guildId, key.userId);
  if (row?.caseId !== key.caseId) return false;
  if (forgetWrittenReplacement(db, row)) return true;
  updateIdentity(db, key, { confirmedAt: at });
  return false;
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
  if (!guildId || !targetId || !botId) return;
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
  if (row.provenance === 'adopted') {
    if (row.confirmedAt === since && at >= since) removeTempBan(db, guildId, targetId, row.caseId);
    return;
  }
  if (row.provenance === 'legacy') {
    if (executorId && executorId !== botId && at > since) {
      removeTempBan(db, guildId, targetId, row.caseId);
    }
    return;
  }
  if (
    executorId === botId &&
    action === AuditLogEvent.MemberBanAdd &&
    entry.reason === row.banReason
  ) {
    if (row.banAuditAt !== null && at <= row.banAuditAt) return;
    row.banAuditAt = at;
    if (row.confirmedAt !== null && forgetWrittenReplacement(db, row)) return;
    updateIdentity(db, row, { banAuditAt: at });
  } else if (row.externalAuditAt === null || at > row.externalAuditAt) {
    row.externalAuditAt = at;
    if (row.confirmedAt !== null && forgetWrittenReplacement(db, row)) return;
    updateIdentity(db, row, { externalAuditAt: at });
  }
}
