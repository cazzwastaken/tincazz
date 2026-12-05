import { and, count, desc, eq, gt, isNull, lt, ne } from 'drizzle-orm';
import type { DbOrTx } from '../../db/index.js';
import {
  type AppealStatus,
  guildSettings,
  moderationAppeals,
  moderationCases,
} from '../../db/schema.js';

export type Appeal = typeof moderationAppeals.$inferSelect;

/** The appeals channel, or undefined while appeals are off. */
export function appealsChannelId(db: DbOrTx, guildId: string): string | undefined {
  const row = db
    .select({ channelId: guildSettings.appealsChannelId })
    .from(guildSettings)
    .where(eq(guildSettings.guildId, guildId))
    .get();
  return row?.channelId ?? undefined;
}

/** Sets (or clears, with undefined) the appeals channel and returns the previous one. */
export function setAppealsChannel(
  db: DbOrTx,
  guildId: string,
  channelId: string | undefined,
  now: number,
): string | undefined {
  const previous = appealsChannelId(db, guildId);
  const set = { appealsChannelId: channelId ?? null, updatedAt: now };
  db.insert(guildSettings)
    .values({ guildId, ...set })
    .onConflictDoUpdate({ target: guildSettings.guildId, set })
    .run();
  return previous;
}

/** Turns appeals off wherever this channel was the appeals channel; returns those servers. */
export function clearAppealsChannelEverywhere(
  db: DbOrTx,
  channelId: string,
  now: number,
): string[] {
  return db
    .update(guildSettings)
    .set({ appealsChannelId: null, updatedAt: now })
    .where(eq(guildSettings.appealsChannelId, channelId))
    .returning({ guildId: guildSettings.guildId })
    .all()
    .map(({ guildId }) => guildId);
}

const key = (guildId: string, caseId: number) =>
  and(eq(moderationAppeals.guildId, guildId), eq(moderationAppeals.caseId, caseId));

export function getAppeal(db: DbOrTx, guildId: string, caseId: number): Appeal | undefined {
  return db.select().from(moderationAppeals).where(key(guildId, caseId)).get();
}

/** Open appeals in a server, for `/settings show`. */
export function countOpenAppeals(db: DbOrTx, guildId: string): number {
  const row = db
    .select({ n: count() })
    .from(moderationAppeals)
    .where(and(eq(moderationAppeals.guildId, guildId), eq(moderationAppeals.status, 'open')))
    .get();
  return row?.n ?? 0;
}

export interface AppealClaim {
  guildId: string;
  caseId: number;
  userId: string;
  text: string;
  now: number;
}

/**
 * Claims the one appeal of a ban case, before its card is posted. Also takes over a claim whose
 * card was never posted for `abandonedMs` (the bot stopped in between). Undefined when the case
 * already has an appeal.
 */
export function claimAppeal(
  db: DbOrTx,
  { guildId, caseId, userId, text, now }: AppealClaim,
  abandonedMs: number,
): Appeal | undefined {
  return db.transaction((tx) => {
    const inserted = tx
      .insert(moderationAppeals)
      .values({ guildId, caseId, userId, text, status: 'open', createdAt: now })
      .onConflictDoNothing()
      .returning()
      .get();
    if (inserted) return inserted;
    return tx
      .update(moderationAppeals)
      .set({ text, createdAt: now })
      .where(
        and(
          key(guildId, caseId),
          eq(moderationAppeals.status, 'open'),
          isNull(moderationAppeals.messageId),
          lt(moderationAppeals.createdAt, now - abandonedMs),
        ),
      )
      .returning()
      .get();
  });
}

/** Records where the card of a claimed appeal was posted. */
export function attachAppealCard(
  db: DbOrTx,
  guildId: string,
  caseId: number,
  channelId: string,
  messageId: string,
): void {
  db.update(moderationAppeals).set({ channelId, messageId }).where(key(guildId, caseId)).run();
}

/** Drops a claim whose card could not be posted, so the user can try again. */
export function dropAppealClaim(db: DbOrTx, guildId: string, caseId: number): void {
  db.delete(moderationAppeals)
    .where(
      and(
        key(guildId, caseId),
        eq(moderationAppeals.status, 'open'),
        isNull(moderationAppeals.messageId),
      ),
    )
    .run();
}

export interface AppealDecision {
  status: Exclude<AppealStatus, 'open'>;
  actorId: string;
  reason?: string;
  now: number;
}

/**
 * Records the first decision on an open appeal, atomically: undefined when someone decided it
 * first (or it does not exist).
 */
export function decideAppeal(
  db: DbOrTx,
  guildId: string,
  caseId: number,
  { status, actorId, reason, now }: AppealDecision,
): Appeal | undefined {
  return db
    .update(moderationAppeals)
    .set({ status, decidedBy: actorId, decidedAt: now, decisionReason: reason ?? null })
    .where(and(key(guildId, caseId), eq(moderationAppeals.status, 'open')))
    .returning()
    .get();
}

/** Saves what came of a decision: the unban case, whether the user got the DM. */
export function noteAppealOutcome(
  db: DbOrTx,
  guildId: string,
  caseId: number,
  outcome: { unbanCaseId?: number; userNotified?: boolean },
): Appeal | undefined {
  return db
    .update(moderationAppeals)
    .set({
      ...(outcome.unbanCaseId === undefined ? {} : { unbanCaseId: outcome.unbanCaseId }),
      ...(outcome.userNotified === undefined ? {} : { userNotified: outcome.userNotified }),
    })
    .where(key(guildId, caseId))
    .returning()
    .get();
}

/**
 * Whether a newer case ended the ban this case started: an unban (by staff, an accepted appeal or
 * the expiry) that Discord did not refuse. A later ban case without one is the same ban with a new
 * expiry. Such a case makes the old Appeal button stale, so it can't lift a later ban.
 */
export function banLiftedSince(
  db: DbOrTx,
  guildId: string,
  userId: string,
  caseId: number,
): boolean {
  return (
    db
      .select({ id: moderationCases.id })
      .from(moderationCases)
      .where(
        and(
          eq(moderationCases.guildId, guildId),
          eq(moderationCases.targetId, userId),
          gt(moderationCases.id, caseId),
          eq(moderationCases.action, 'unban'),
          ne(moderationCases.status, 'failed'),
        ),
      )
      .orderBy(desc(moderationCases.id))
      .limit(1)
      .get() !== undefined
  );
}
