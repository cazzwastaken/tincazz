import { container } from '@sapphire/framework';
import { AuditLogEvent } from 'discord.js';
import { and, asc, count, eq, lte, min } from 'drizzle-orm';
import type { DbOrTx } from '../../db/index.js';
import { moderationTempBans } from '../../db/schema.js';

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
  const values = { ...row, nextAttemptAt: row.expiresAt };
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
  guild_id?: string;
  action_type: number;
  user_id: string | null;
  target_id: string | null;
}

/**
 * A ban or unban by anyone but this bot takes the user out of Tincazz's hands: their timed ban, if
 * any, is forgotten. Read from raw gateway events, before (and whatever) the mod log budget drops.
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
  removeTempBan(db, guildId, targetId);
}
