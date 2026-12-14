import { and, eq, or, sql } from 'drizzle-orm';
import type { DbOrTx } from '../../db/index.js';
import { socialActions } from '../../db/schema.js';
import { type ActionName, actionNames, isActionName } from './actions.js';

export const socialLimits = {
  /**
   * The same actor, target and action counts at most once in this window. The image cooldown
   * already spaces one user's commands; this keeps a pair's count from being farmed with them.
   */
  countCooldownMs: 60_000,
} as const;

export interface RecordedAction {
  /** the count after this action */
  count: number;
  /** false when it fell inside the cooldown and was not added */
  counted: boolean;
}

/**
 * Counts `from` doing `action` to `to` in a server, atomically: one upsert that adds 1 unless
 * the row was counted within `socialLimits.countCooldownMs`, then the count as it stands.
 */
export function recordAction(
  db: DbOrTx,
  input: { guildId: string; action: ActionName; fromUserId: string; toUserId: string; now: number },
): RecordedAction {
  const { guildId, action, fromUserId, toUserId, now } = input;
  return db.transaction((tx) => {
    const added = tx
      .insert(socialActions)
      .values({ guildId, action, fromUserId, toUserId, count: 1, updatedAt: now })
      .onConflictDoUpdate({
        target: [
          socialActions.guildId,
          socialActions.fromUserId,
          socialActions.toUserId,
          socialActions.action,
        ],
        set: { count: sql`${socialActions.count} + 1`, updatedAt: now },
        setWhere: sql`${socialActions.updatedAt} <= ${now - socialLimits.countCooldownMs}`,
      })
      .returning({ count: socialActions.count })
      .get();
    if (added) return { count: added.count, counted: true };
    const current = tx
      .select({ count: socialActions.count })
      .from(socialActions)
      .where(
        and(
          eq(socialActions.guildId, guildId),
          eq(socialActions.fromUserId, fromUserId),
          eq(socialActions.toUserId, toUserId),
          eq(socialActions.action, action),
        ),
      )
      .get();
    return { count: current?.count ?? 0, counted: false };
  });
}

/** Counts between two members of a server, each way, by action (actions never done are left out). */
export interface PairCounts {
  action: ActionName;
  /** `a` to `b` */
  given: number;
  /** `b` to `a` */
  received: number;
}

/** What `a` and `b` did to each other in a server, in `actionNames` order. With `a === b`, self-actions. */
export function pairCounts(db: DbOrTx, guildId: string, a: string, b: string): PairCounts[] {
  const rows = db
    .select()
    .from(socialActions)
    .where(
      and(
        eq(socialActions.guildId, guildId),
        or(
          and(eq(socialActions.fromUserId, a), eq(socialActions.toUserId, b)),
          and(eq(socialActions.fromUserId, b), eq(socialActions.toUserId, a)),
        ),
      ),
    )
    .all();
  const counts = new Map<ActionName, PairCounts>();
  for (const row of rows) {
    if (!isActionName(row.action)) continue;
    const entry = counts.get(row.action) ?? { action: row.action, given: 0, received: 0 };
    if (row.fromUserId === a) entry.given = row.count;
    else entry.received = row.count;
    counts.set(row.action, entry);
  }
  return actionNames.flatMap((action) => {
    const entry = counts.get(action);
    return entry ? [entry] : [];
  });
}

/** Deletes a member's social counts in a server, given and received (a departed member's purge). */
export function purgeMemberActions(db: DbOrTx, guildId: string, userId: string): void {
  db.delete(socialActions)
    .where(
      and(
        eq(socialActions.guildId, guildId),
        or(eq(socialActions.fromUserId, userId), eq(socialActions.toUserId, userId)),
      ),
    )
    .run();
}
