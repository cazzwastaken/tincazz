import { randomBytes } from 'node:crypto';
import { and, asc, count, eq, gt, isNull, lt } from 'drizzle-orm';
import type { DbOrTx } from '../../db/index.js';
import {
  type AppealStatus,
  guildSettings,
  moderationAppeals,
  moderationCases,
} from '../../db/schema.js';
import { appealNoncePrefix } from './custom-ids.js';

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

/** The role a new appeal card pings, if any. */
export function appealsPingRoleId(db: DbOrTx, guildId: string): string | undefined {
  const row = db
    .select({ roleId: guildSettings.appealsPingRoleId })
    .from(guildSettings)
    .where(eq(guildSettings.guildId, guildId))
    .get();
  return row?.roleId ?? undefined;
}

/**
 * Sets (or clears, with undefined) the appeals channel and returns the previous one. The ping role
 * goes with it: `pingRoleId` when given, and none once appeals are off.
 */
export function setAppealsChannel(
  db: DbOrTx,
  guildId: string,
  channelId: string | undefined,
  now: number,
  pingRoleId?: string,
): string | undefined {
  const previous = appealsChannelId(db, guildId);
  const set = {
    appealsChannelId: channelId ?? null,
    appealsPingRoleId: channelId === undefined ? null : (pingRoleId ?? null),
    updatedAt: now,
  };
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
    .set({ appealsChannelId: null, appealsPingRoleId: null, updatedAt: now })
    .where(eq(guildSettings.appealsChannelId, channelId))
    .returning({ guildId: guildSettings.guildId })
    .all()
    .map(({ guildId }) => guildId);
}

/** Stops pinging a deleted role for new appeals; true when it was the ping role. */
export function clearAppealsPingRoleIf(
  db: DbOrTx,
  guildId: string,
  roleId: string,
  now: number,
): boolean {
  const result = db
    .update(guildSettings)
    .set({ appealsPingRoleId: null, updatedAt: now })
    .where(and(eq(guildSettings.guildId, guildId), eq(guildSettings.appealsPingRoleId, roleId)))
    .run();
  return result.changes > 0;
}

const key = (guildId: string, caseId: number) =>
  and(eq(moderationAppeals.guildId, guildId), eq(moderationAppeals.caseId, caseId));

export function getAppeal(db: DbOrTx, guildId: string, caseId: number): Appeal | undefined {
  return db.select().from(moderationAppeals).where(key(guildId, caseId)).get();
}

/** A current destination or one that may still hold a posted or unresolved appeal card. */
export function isAppealsChannel(db: DbOrTx, guildId: string, channelId: string): boolean {
  return (
    appealsChannelId(db, guildId) === channelId ||
    db
      .select({ id: moderationAppeals.caseId })
      .from(moderationAppeals)
      .where(
        and(eq(moderationAppeals.guildId, guildId), eq(moderationAppeals.channelId, channelId)),
      )
      .limit(1)
      .get() !== undefined
  );
}

/** Open appeals in a server (for `/settings show`), or only those posted in one channel. */
export function countOpenAppeals(db: DbOrTx, guildId: string, channelId?: string): number {
  const row = db
    .select({ n: count() })
    .from(moderationAppeals)
    .where(
      and(
        eq(moderationAppeals.guildId, guildId),
        eq(moderationAppeals.status, 'open'),
        channelId === undefined ? undefined : eq(moderationAppeals.channelId, channelId),
      ),
    )
    .get();
  return row?.n ?? 0;
}

export interface AppealClaim {
  guildId: string;
  caseId: number;
  userId: string;
  text: string;
  channelId: string;
  now: number;
}

function publication(channelId: string, now: number) {
  return {
    channelId,
    messageId: null,
    publishToken: `${appealNoncePrefix}${randomBytes(9).toString('hex')}`,
    publishAttemptAt: now,
  };
}

/** Claims the one appeal of a ban case, before its card is posted. */
export function claimAppeal(
  db: DbOrTx,
  { guildId, caseId, userId, text, channelId, now }: AppealClaim,
): Appeal | undefined {
  return db
    .insert(moderationAppeals)
    .values({
      guildId,
      caseId,
      userId,
      text,
      status: 'open',
      createdAt: now,
      ...publication(channelId, now),
    })
    .onConflictDoNothing()
    .returning()
    .get();
}

/** The same appeal and card generation, still open (or, `lifted`, closed by its ban's lift). */
function sameCard(appeal: Appeal, lifted = false) {
  return and(
    key(appeal.guildId, appeal.caseId),
    lifted
      ? and(eq(moderationAppeals.status, 'accepted'), isNull(moderationAppeals.decidedBy))
      : eq(moderationAppeals.status, 'open'),
    eq(moderationAppeals.userId, appeal.userId),
    eq(moderationAppeals.createdAt, appeal.createdAt),
    appeal.channelId === null
      ? isNull(moderationAppeals.channelId)
      : eq(moderationAppeals.channelId, appeal.channelId),
    appeal.messageId === null
      ? isNull(moderationAppeals.messageId)
      : eq(moderationAppeals.messageId, appeal.messageId),
    appeal.publishToken === null
      ? isNull(moderationAppeals.publishToken)
      : eq(moderationAppeals.publishToken, appeal.publishToken),
  );
}

/** Compare-and-set after proving the old publication is absent. Keep the original user's text. */
export function retryAppealCard(
  db: DbOrTx,
  appeal: Appeal,
  channelId: string,
  now: number,
): Appeal | undefined {
  return db
    .update(moderationAppeals)
    .set(publication(channelId, now))
    .where(sameCard(appeal))
    .returning()
    .get();
}

/**
 * Attaches a sent or recovered message only to the pending generation it belongs to: an open
 * appeal, or one its ban's lift closed before the card's receipt was saved (so the card can still
 * be shown closed).
 */
export function attachAppealCard(db: DbOrTx, appeal: Appeal, messageId: string): boolean {
  if (appeal.messageId !== null || appeal.publishToken === null) return false;
  const lifted = isLiftedAppeal(appeal);
  if (appeal.status !== 'open' && !lifted) return false;
  const attached = db
    .update(moderationAppeals)
    .set({ messageId })
    .where(sameCard(appeal, lifted))
    .run();
  return attached.changes > 0;
}

/** Only a confirmed refusal releases a new claim. A replacement refusal retains the appeal. */
export function refuseAppealCard(db: DbOrTx, appeal: Appeal, first: boolean): void {
  if (appeal.messageId !== null || appeal.publishToken === null) return;
  if (first) {
    db.delete(moderationAppeals).where(sameCard(appeal)).run();
  } else {
    db.update(moderationAppeals)
      .set({ publishToken: null, publishAttemptAt: null })
      .where(sameCard(appeal))
      .run();
  }
}

export interface AppealDecision {
  status: Exclude<AppealStatus, 'open'>;
  actorId: string;
  reason?: string;
  unbanCaseId?: number;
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
  { status, actorId, reason, now, unbanCaseId }: AppealDecision,
): Appeal | undefined {
  return db
    .update(moderationAppeals)
    .set({
      status,
      decidedBy: actorId,
      decidedAt: now,
      decisionReason: reason ?? null,
      unbanCaseId,
    })
    .where(and(key(guildId, caseId), eq(moderationAppeals.status, 'open')))
    .returning()
    .get();
}

/**
 * Closed because its ban was lifted another way (an unban case, a timed ban's end, an unban in
 * Discord) rather than decided on its card: saved as accepted with nobody deciding, and with the
 * lifting unban case when there is one.
 */
export function isLiftedAppeal(appeal: Appeal): boolean {
  return appeal.status !== 'open' && appeal.decidedBy === null;
}

const lifted = (unbanCaseId: number | undefined, now: number) => ({
  status: 'accepted' as const,
  decidedBy: null,
  decidedAt: now,
  decisionReason: null,
  unbanCaseId: unbanCaseId ?? null,
});

/**
 * Closes a user's open appeals once their ban is lifted another way: those of bans older than the
 * unban case, or every one when Discord says the user is no longer banned (no `unbanCaseId`).
 */
export function markAppealsLifted(
  db: DbOrTx,
  guildId: string,
  userId: string,
  { unbanCaseId, now }: { unbanCaseId?: number; now: number },
): Appeal[] {
  return db
    .update(moderationAppeals)
    .set(lifted(unbanCaseId, now))
    .where(
      and(
        eq(moderationAppeals.guildId, guildId),
        eq(moderationAppeals.userId, userId),
        eq(moderationAppeals.status, 'open'),
        unbanCaseId === undefined ? undefined : lt(moderationAppeals.caseId, unbanCaseId),
      ),
    )
    .returning()
    .all();
}

/** Closes one open appeal whose ban is already lifted, atomically like `decideAppeal`. */
export function markAppealLifted(
  db: DbOrTx,
  guildId: string,
  caseId: number,
  { unbanCaseId, now }: { unbanCaseId?: number; now: number },
): Appeal | undefined {
  return db
    .update(moderationAppeals)
    .set(lifted(unbanCaseId, now))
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
 * The first newer applied unban case that lifted this ban, if any. An uncertain or pending unban
 * proves nothing.
 */
export function liftingUnbanId(
  db: DbOrTx,
  guildId: string,
  userId: string,
  caseId: number,
): number | undefined {
  return db
    .select({ id: moderationCases.id })
    .from(moderationCases)
    .where(
      and(
        eq(moderationCases.guildId, guildId),
        eq(moderationCases.targetId, userId),
        gt(moderationCases.id, caseId),
        eq(moderationCases.action, 'unban'),
        eq(moderationCases.status, 'applied'),
        isNull(moderationCases.importChannelId),
      ),
    )
    .orderBy(asc(moderationCases.id))
    .limit(1)
    .get()?.id;
}

/** Whether a newer applied case lifted this ban (`liftingUnbanId`). */
export function banLiftedSince(
  db: DbOrTx,
  guildId: string,
  userId: string,
  caseId: number,
): boolean {
  return liftingUnbanId(db, guildId, userId, caseId) !== undefined;
}
