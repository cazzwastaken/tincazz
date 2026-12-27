import {
  and,
  asc,
  between,
  count,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  notExists,
  or,
  type SQL,
  sql,
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/sqlite-core';
import type { Db, DbOrTx } from '../../db/index.js';
import { moderationCases } from '../../db/schema.js';
import { logMod, type ModEvent } from '../logs/index.js';
import { moderationAuditPrefix } from './rest.js';

export type ModerationCase = typeof moderationCases.$inferSelect;
type TerminalStatus = Exclude<ModerationCase['status'], 'pending'>;
type CaseInput = Omit<
  ModerationCase,
  'id' | 'status' | 'relatedCaseId' | 'expiresAt' | 'importChannelId'
> & {
  status?: 'applied';
  relatedCaseId?: number;
  expiresAt?: number;
};

export type DynoCaseInput = Pick<CaseInput, 'actorId' | 'targetId' | 'reason' | 'createdAt'> & {
  action: 'ban' | 'unban' | 'kick' | 'warn';
  messageId: string;
};

export interface DynoImportResult {
  added: number;
  duplicates: number;
}

export function caseByInteraction(db: DbOrTx, guildId: string, interactionId: string) {
  return db
    .select()
    .from(moderationCases)
    .where(
      and(eq(moderationCases.guildId, guildId), eq(moderationCases.interactionId, interactionId)),
    )
    .get();
}

function insertCase(db: DbOrTx, input: CaseInput, importChannelId?: string) {
  return db
    .insert(moderationCases)
    .values({
      ...input,
      importChannelId,
      id: sql<number>`(select coalesce(max(${moderationCases.id}), 0) + 1 from ${moderationCases} where ${moderationCases.guildId} = ${input.guildId})`,
      status: input.status ?? 'pending',
    })
    .onConflictDoNothing({ target: [moderationCases.guildId, moderationCases.interactionId] });
}

/** Reserve the audit trail before any Discord write. A repeated interaction must not write again. */
export function reserveCase(db: DbOrTx, input: CaseInput) {
  const inserted = insertCase(db, input).returning().get();
  if (inserted) return { created: true, entry: inserted };
  const entry = caseByInteraction(db, input.guildId, input.interactionId);
  if (!entry) throw new Error('Could not reserve moderation case');
  return { created: false, entry };
}

/** A Dyno scan inserts only inert history; its source message ID makes it safe to repeat. */
export function recordDynoCases(
  db: Db,
  guildId: string,
  importChannelId: string,
  cases: readonly DynoCaseInput[],
  dryRun: boolean,
): DynoImportResult {
  if (!cases.length) return { added: 0, duplicates: 0 };
  const interactionIdOf = (messageId: string) => `import:dyno:${messageId}`;
  if (dryRun) {
    const row = db
      .select({ n: count() })
      .from(moderationCases)
      .where(
        and(
          eq(moderationCases.guildId, guildId),
          inArray(
            moderationCases.interactionId,
            cases.map(({ messageId }) => interactionIdOf(messageId)),
          ),
        ),
      )
      .get();
    const duplicates = row?.n ?? 0;
    return { added: cases.length - duplicates, duplicates };
  }
  const added = db.transaction((tx) => {
    let inserted = 0;
    // Discord returns newest first; number a batch from its oldest message.
    for (let i = cases.length - 1; i >= 0; i--) {
      const { messageId, ...entry } = cases[i] as DynoCaseInput;
      inserted += insertCase(
        tx,
        { ...entry, guildId, interactionId: interactionIdOf(messageId), status: 'applied' },
        importChannelId,
      ).run().changes;
    }
    return inserted;
  });
  return { added, duplicates: cases.length - added };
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

export function hasImportedCases(db: DbOrTx, guildId: string, targetId: string): boolean {
  return (
    db
      .select({ id: moderationCases.id })
      .from(moderationCases)
      .where(
        and(
          eq(moderationCases.guildId, guildId),
          eq(moderationCases.targetId, targetId),
          isNotNull(moderationCases.importChannelId),
        ),
      )
      .get() !== undefined
  );
}

/** Cases per `/history` page; Older and Newer move by one page. */
export const historyPageSize = 10;

/** A case number anchors the page in recorded-time order, with IDs breaking ties. */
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

function historyFilter(
  db: DbOrTx,
  guildId: string,
  targetId: string,
  activeWarnings: boolean,
  readableImports?: string[],
) {
  const native = isNull(moderationCases.importChannelId);
  const base = and(
    eq(moderationCases.guildId, guildId),
    eq(moderationCases.targetId, targetId),
    !activeWarnings && readableImports?.length
      ? or(native, inArray(moderationCases.importChannelId, readableImports))
      : native,
  );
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

function historyBound({ createdAt, id }: Pick<ModerationCase, 'createdAt' | 'id'>, newer: boolean) {
  const position = sql`(${moderationCases.createdAt}, ${moderationCases.id})`;
  const bound = sql`(${createdAt}, ${id})`;
  return newer ? sql`${position} > ${bound}` : sql`${position} < ${bound}`;
}

/** One page of a user's cases in this server, and whether there are more either side. */
export function historyPage(
  db: DbOrTx,
  guildId: string,
  targetId: string,
  {
    activeWarnings = false,
    cursor,
    readableImports,
  }: { activeWarnings?: boolean; cursor?: HistoryCursor; readableImports?: string[] } = {},
): HistoryPage {
  const filter = historyFilter(db, guildId, targetId, activeWarnings, readableImports);
  const newer = cursor?.direction === 'newer';
  const anchor = cursor
    ? db
        .select({ createdAt: moderationCases.createdAt, id: moderationCases.id })
        .from(moderationCases)
        .where(
          and(
            eq(moderationCases.guildId, guildId),
            eq(moderationCases.targetId, targetId),
            eq(moderationCases.id, cursor.id),
          ),
        )
        .get()
    : undefined;
  if (cursor && !anchor) return { entries: [], older: false, newer: false };
  // An anchor may have become hidden since the last page; only results use the current filter.
  const order = newer ? asc : desc;
  const rows = db
    .select()
    .from(moderationCases)
    .where(and(filter, anchor && historyBound(anchor, newer)))
    .orderBy(order(moderationCases.createdAt), order(moderationCases.id))
    .limit(historyPageSize)
    .all();
  const entries = newer ? rows.reverse() : rows;
  const exists = (condition: SQL) =>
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
    older: last ? exists(historyBound(last, false)) : false,
    newer: first ? exists(historyBound(first, true)) : false,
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

/** How many active warnings a user has: applied and not revoked, as `/history` shows them. */
export function countActiveWarnings(db: DbOrTx, guildId: string, targetId: string): number {
  const row = db
    .select({ n: count() })
    .from(moderationCases)
    .where(historyFilter(db, guildId, targetId, true))
    .get();
  return row?.n ?? 0;
}

/** How many cases a user has from before `before`, without imported ones (their channel may be private). */
export function countCases(db: DbOrTx, guildId: string, targetId: string, before: number): number {
  const row = db
    .select({ n: count() })
    .from(moderationCases)
    .where(
      and(
        eq(moderationCases.guildId, guildId),
        eq(moderationCases.targetId, targetId),
        isNull(moderationCases.importChannelId),
        lt(moderationCases.createdAt, before),
      ),
    )
    .get();
  return row?.n ?? 0;
}

/** Whether a kick or ban of this user that may have worked was reserved in this time span. */
export function hasRemovalCase(
  db: DbOrTx,
  guildId: string,
  targetId: string,
  from: number,
  to: number,
): boolean {
  const row = db
    .select({ id: moderationCases.id })
    .from(moderationCases)
    .where(
      and(
        eq(moderationCases.guildId, guildId),
        eq(moderationCases.targetId, targetId),
        isNull(moderationCases.importChannelId),
        inArray(moderationCases.action, ['kick', 'ban']),
        ne(moderationCases.status, 'failed'),
        between(moderationCases.createdAt, from, to),
      ),
    )
    .limit(1)
    .get();
  return row !== undefined;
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
    if (
      warning?.action !== 'warn' ||
      warning.status !== 'applied' ||
      warning.importChannelId !== null
    ) {
      return { kind: 'not-found' };
    }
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

/** The interaction ID of one user's case from a `/raid ban`, so a repeated press finds it. */
export const massBanInteractionId = (token: string, userId: string) => `raid:${token}:${userId}`;

/** Whether a case was reserved by `/raid ban` rather than by a `/ban`. */
export const isMassBanCase = (entry: { interactionId: string }) =>
  entry.interactionId.startsWith('raid:');

/**
 * Discord's audit reason is capped at 512 URL-encoded characters. A request that covers a run of
 * cases names the last one too.
 */
export function auditReason(entry: ModerationCase, lastId = entry.id): string {
  const cases = lastId === entry.id ? `${entry.id}` : `${entry.id} to #${lastId}`;
  let reason = `${moderationAuditPrefix}${cases} (${entry.actorId}): `;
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
export async function logCase(entry: ModerationCase, extras: CaseExtras = {}): Promise<void> {
  await logMod(entry.guildId, { type: 'case', entry, ...extras }, entry.createdAt);
}
