import { and, asc, count, desc, eq, gt, lt, notExists, type SQL, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/sqlite-core';
import type { DbOrTx } from '../../db/index.js';
import { moderationCases } from '../../db/schema.js';
import { logMod, type ModEvent } from '../logs/index.js';
import { moderationAuditPrefix } from './rest.js';

export type ModerationCase = typeof moderationCases.$inferSelect;
type TerminalStatus = Exclude<ModerationCase['status'], 'pending'>;
type CaseInput = Omit<ModerationCase, 'id' | 'status' | 'relatedCaseId' | 'expiresAt'> & {
  status?: 'applied';
  relatedCaseId?: number;
  expiresAt?: number;
};

export function caseByInteraction(db: DbOrTx, guildId: string, interactionId: string) {
  return db
    .select()
    .from(moderationCases)
    .where(
      and(eq(moderationCases.guildId, guildId), eq(moderationCases.interactionId, interactionId)),
    )
    .get();
}

/** Reserve the audit trail before any Discord write. A repeated interaction must not write again. */
export function reserveCase(db: DbOrTx, input: CaseInput) {
  const inserted = db
    .insert(moderationCases)
    .values({
      ...input,
      id: sql<number>`(select coalesce(max(${moderationCases.id}), 0) + 1 from ${moderationCases} where ${moderationCases.guildId} = ${input.guildId})`,
      status: input.status ?? 'pending',
    })
    .onConflictDoNothing({ target: [moderationCases.guildId, moderationCases.interactionId] })
    .returning()
    .get();
  if (inserted) return { created: true, entry: inserted };
  const entry = caseByInteraction(db, input.guildId, input.interactionId);
  if (!entry) throw new Error('Could not reserve moderation case');
  return { created: false, entry };
}

export function finishCase(db: DbOrTx, guildId: string, id: number, status: TerminalStatus) {
  return db
    .update(moderationCases)
    .set({ status })
    .where(
      and(
        eq(moderationCases.guildId, guildId),
        eq(moderationCases.id, id),
        eq(moderationCases.status, 'pending'),
      ),
    )
    .returning()
    .get();
}

export function getCase(db: DbOrTx, guildId: string, id: number) {
  return db
    .select()
    .from(moderationCases)
    .where(and(eq(moderationCases.guildId, guildId), eq(moderationCases.id, id)))
    .get();
}

/** Cases per `/mod history` page; Older and Newer move by one page. */
export const historyPageSize = 10;

/** Where a history page starts: just older or just newer than a case number. */
export interface HistoryCursor {
  direction: 'older' | 'newer';
  id: number;
}

export interface HistoryPage {
  /** Newest first. */
  entries: ModerationCase[];
  older: boolean;
  newer: boolean;
}

const reversals = alias(moderationCases, 'reversals');

function historyFilter(db: DbOrTx, guildId: string, targetId: string, activeWarnings: boolean) {
  const base = and(eq(moderationCases.guildId, guildId), eq(moderationCases.targetId, targetId));
  if (!activeWarnings) return base;
  const reversed = db
    .select({ id: reversals.id })
    .from(reversals)
    .where(
      and(
        eq(reversals.guildId, moderationCases.guildId),
        eq(reversals.relatedCaseId, moderationCases.id),
        eq(reversals.action, 'revoke-warning'),
      ),
    );
  return and(
    base,
    eq(moderationCases.action, 'warn'),
    eq(moderationCases.status, 'applied'),
    notExists(reversed),
  );
}

/** One page of a user's cases in this server, and whether there are more either side. */
export function historyPage(
  db: DbOrTx,
  guildId: string,
  targetId: string,
  { activeWarnings = false, cursor }: { activeWarnings?: boolean; cursor?: HistoryCursor } = {},
): HistoryPage {
  const filter = historyFilter(db, guildId, targetId, activeWarnings);
  const newer = cursor?.direction === 'newer';
  const rows = db
    .select()
    .from(moderationCases)
    .where(
      and(
        filter,
        cursor === undefined
          ? undefined
          : newer
            ? gt(moderationCases.id, cursor.id)
            : lt(moderationCases.id, cursor.id),
      ),
    )
    .orderBy(newer ? asc(moderationCases.id) : desc(moderationCases.id))
    .limit(historyPageSize)
    .all();
  const entries = newer ? rows.reverse() : rows;
  const exists = (condition: SQL | undefined) =>
    db
      .select({ id: moderationCases.id })
      .from(moderationCases)
      .where(and(filter, condition))
      .limit(1)
      .get() !== undefined;
  const first = entries[0];
  const last = entries.at(-1);
  return {
    entries,
    older: last ? exists(lt(moderationCases.id, last.id)) : false,
    newer: first ? exists(gt(moderationCases.id, first.id)) : false,
  };
}

export function listCases(db: DbOrTx, guildId: string, targetId: string, before?: number) {
  const cursor = before === undefined ? undefined : { direction: 'older' as const, id: before };
  return historyPage(db, guildId, targetId, { cursor }).entries;
}

export function listActiveWarnings(db: DbOrTx, guildId: string, targetId: string, before?: number) {
  const cursor = before === undefined ? undefined : { direction: 'older' as const, id: before };
  return historyPage(db, guildId, targetId, { activeWarnings: true, cursor }).entries;
}

/** How many active warnings a user has: applied and not revoked, as `/mod history` shows them. */
export function countActiveWarnings(db: DbOrTx, guildId: string, targetId: string): number {
  const row = db
    .select({ n: count() })
    .from(moderationCases)
    .where(historyFilter(db, guildId, targetId, true))
    .get();
  return row?.n ?? 0;
}

type RevokeInput = Omit<
  CaseInput,
  'action' | 'status' | 'relatedCaseId' | 'targetId' | 'expiresAt'
> & {
  relatedCaseId: number;
};
type RevokeResult =
  | { kind: 'revoked'; entry: ModerationCase }
  | { kind: 'duplicate'; entry: ModerationCase }
  | { kind: 'not-found'; entry?: undefined }
  | { kind: 'already-revoked'; entry?: undefined };

export function warningReversal(db: DbOrTx, guildId: string, warningId: number) {
  return db
    .select({ id: moderationCases.id })
    .from(moderationCases)
    .where(
      and(
        eq(moderationCases.guildId, guildId),
        eq(moderationCases.relatedCaseId, warningId),
        eq(moderationCases.action, 'revoke-warning'),
      ),
    )
    .get();
}

/** The cases that name this one as their related case, oldest first. */
export function laterCases(db: DbOrTx, guildId: string, id: number) {
  return db
    .select({
      id: moderationCases.id,
      action: moderationCases.action,
      status: moderationCases.status,
    })
    .from(moderationCases)
    .where(and(eq(moderationCases.guildId, guildId), eq(moderationCases.relatedCaseId, id)))
    .orderBy(asc(moderationCases.id))
    .all();
}

/** The original warning remains in history; the reversal is a separate, attributable case. */
export function revokeWarning(db: DbOrTx, input: RevokeInput): RevokeResult {
  return db.transaction((tx) => {
    const duplicate = caseByInteraction(tx, input.guildId, input.interactionId);
    if (duplicate) return { kind: 'duplicate', entry: duplicate };
    const warning = getCase(tx, input.guildId, input.relatedCaseId);
    if (warning?.action !== 'warn' || warning.status !== 'applied') return { kind: 'not-found' };
    if (warningReversal(tx, input.guildId, warning.id)) return { kind: 'already-revoked' };
    const { entry } = reserveCase(tx, {
      ...input,
      action: 'revoke-warning',
      targetId: warning.targetId,
      status: 'applied',
    });
    return { kind: 'revoked', entry };
  });
}

/** Discord's audit reason is capped at 512 URL-encoded characters. */
export function auditReason(entry: ModerationCase): string {
  let reason = `${moderationAuditPrefix}${entry.id} (${entry.actorId}): `;
  let length = encodeURIComponent(reason).length;
  for (const raw of entry.reason) {
    const code = raw.charCodeAt(0);
    const char = raw.length === 1 && code >= 0xd800 && code <= 0xdfff ? '\uFFFD' : raw;
    length += encodeURIComponent(char).length;
    if (length > 512) break;
    reason += char;
  }
  return reason.trimEnd();
}

type CaseExtras = Omit<Extract<ModEvent, { type: 'case' }>, 'type' | 'entry'>;

/** Posts the case card. Never throws; the card carries the reason, never a note's text. */
export function logCase(entry: ModerationCase, extras: CaseExtras = {}): Promise<void> {
  return logMod(entry.guildId, { type: 'case', entry, ...extras }, entry.createdAt);
}
