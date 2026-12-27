import { and, asc, eq, inArray } from 'drizzle-orm';
import type { Db, DbOrTx } from '../../db/index.js';
import { moderationCaseEdits } from '../../db/schema.js';
import { getCase, type ModerationCase } from './cases.js';

/**
 * Corrections of a case's reason, append-only. `moderation_cases.reason` never changes: Discord's
 * ban reason is built from it (`auditReason`), and appeals, timed bans and recovery compare the
 * two. What is here is for showing to staff only, so never build a case with a corrected reason.
 */

export const caseEditLimits = {
  /** Corrections one case can have, so its card always fits in a message. */
  perCase: 10,
};

export type CaseEdit = typeof moderationCaseEdits.$inferSelect;

/** A case's corrections, oldest first: the last one is the current reason. */
export function caseEdits(db: DbOrTx, guildId: string, caseId: number): CaseEdit[] {
  return db
    .select()
    .from(moderationCaseEdits)
    .where(and(eq(moderationCaseEdits.guildId, guildId), eq(moderationCaseEdits.caseId, caseId)))
    .orderBy(asc(moderationCaseEdits.edit))
    .all();
}

/** The current reason of each of these cases that was corrected, by case number. */
export function correctedReasons(
  db: DbOrTx,
  guildId: string,
  caseIds: readonly number[],
): Map<number, string> {
  const rows = db
    .select({ caseId: moderationCaseEdits.caseId, reason: moderationCaseEdits.reason })
    .from(moderationCaseEdits)
    .where(
      and(eq(moderationCaseEdits.guildId, guildId), inArray(moderationCaseEdits.caseId, caseIds)),
    )
    .orderBy(asc(moderationCaseEdits.edit))
    .all();
  return new Map(rows.map(({ caseId, reason }) => [caseId, reason]));
}

export type CaseEditResult =
  | { kind: 'edited'; entry: ModerationCase; edit: CaseEdit; previous: string }
  | { kind: 'not-found' | 'imported' | 'pending' | 'unchanged' | 'full' };

/**
 * Adds a correction after reading the case again, in one transaction. Two staff editing at once
 * both get a row: the later one is current and the earlier one stays on the case.
 */
export function recordCaseEdit(
  db: Db,
  input: Pick<CaseEdit, 'guildId' | 'caseId' | 'actorId' | 'reason' | 'createdAt'>,
): CaseEditResult {
  return db.transaction((tx) => {
    const entry = getCase(tx, input.guildId, input.caseId);
    if (!entry) return { kind: 'not-found' };
    if (entry.importChannelId !== null) return { kind: 'imported' };
    if (entry.status === 'pending') return { kind: 'pending' };
    const last = caseEdits(tx, input.guildId, input.caseId).at(-1);
    const previous = last?.reason ?? entry.reason;
    if (previous === input.reason) return { kind: 'unchanged' };
    const number = (last?.edit ?? 0) + 1;
    if (number > caseEditLimits.perCase) return { kind: 'full' };
    const edit = tx
      .insert(moderationCaseEdits)
      .values({ ...input, edit: number })
      .returning()
      .get();
    return { kind: 'edited', entry, edit, previous };
  });
}
