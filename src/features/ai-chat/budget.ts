import { and, eq, lt, sql } from 'drizzle-orm';
import type { DbOrTx } from '../../db/index.js';
import { aiChatBudget } from '../../db/schema.js';

/** Money held for a call in flight; settle or release it against the same day. */
export interface Reservation {
  day: string;
  amount: number;
}

/** The UTC day of a timestamp, `YYYY-MM-DD`. */
export function utcDay(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

function ensureDay(db: DbOrTx, day: string) {
  db.insert(aiChatBudget).values({ day }).onConflictDoNothing().run();
}

/**
 * Holds `amount` pico-USD for today when it fits under `cap` and the day's out-of-budget notice
 * has not been posted, else returns undefined. One
 * conditional update, with no await between the check and the write, so concurrent messages
 * cannot overspend.
 */
export function reserve(
  db: DbOrTx,
  now: number,
  amount: number,
  cap: number,
): Reservation | undefined {
  const day = utcDay(now);
  return db.transaction((tx) => {
    ensureDay(tx, day);
    const result = tx
      .update(aiChatBudget)
      .set({ spent: sql`${aiChatBudget.spent} + ${amount}` })
      .where(
        and(
          eq(aiChatBudget.day, day),
          // Once the day's notice is out the bot stays quiet, even if calls still in flight settle
          // for less than they held and free some room.
          eq(aiChatBudget.noticeSent, false),
          sql`${aiChatBudget.spent} + ${amount} <= ${cap}`,
        ),
      )
      .run();
    return result.changes === 1 ? { day, amount } : undefined;
  });
}

/**
 * Replaces the reservation with what the call really cost, on the day it was reserved (a call
 * that runs past midnight still settles against its own day). The actual cost may exceed the
 * reservation, for example when reasoning tokens are billed.
 */
export function settle(db: DbOrTx, reservation: Reservation, actual: number): void {
  db.update(aiChatBudget)
    .set({ spent: sql`max(0, ${aiChatBudget.spent} - ${reservation.amount} + ${actual})` })
    .where(eq(aiChatBudget.day, reservation.day))
    .run();
}

/** Gives the whole reservation back, for a call the provider refused. */
export function release(db: DbOrTx, reservation: Reservation): void {
  settle(db, reservation, 0);
}

/**
 * Where today's budget stands, checked before anything is spent (even a web search): `open`,
 * `spent` (the cap is reached but the day's notice is not out yet) or `quiet` (the notice is out).
 */
export function budgetState(db: DbOrTx, now: number, cap: number): 'open' | 'spent' | 'quiet' {
  const row = db
    .select({ spent: aiChatBudget.spent, noticeSent: aiChatBudget.noticeSent })
    .from(aiChatBudget)
    .where(eq(aiChatBudget.day, utcDay(now)))
    .get();
  if (!row) return 'open';
  if (row.noticeSent) return 'quiet';
  return row.spent >= cap ? 'spent' : 'open';
}

export function spentToday(db: DbOrTx, now: number): number {
  const row = db
    .select({ spent: aiChatBudget.spent })
    .from(aiChatBudget)
    .where(eq(aiChatBudget.day, utcDay(now)))
    .get();
  return row?.spent ?? 0;
}

/** True for exactly one caller per UTC day: the one that may post the "out of budget" reply. */
export function claimBudgetNotice(db: DbOrTx, now: number): boolean {
  const day = utcDay(now);
  return db.transaction((tx) => {
    ensureDay(tx, day);
    const result = tx
      .update(aiChatBudget)
      .set({ noticeSent: true })
      .where(and(eq(aiChatBudget.day, day), eq(aiChatBudget.noticeSent, false)))
      .run();
    return result.changes === 1;
  });
}

/**
 * Deletes the budget of every UTC day before yesterday. Only today's row (and, for a call that
 * runs past midnight, yesterday's) is ever read, so older days are history nothing needs.
 */
export function pruneBudget(db: DbOrTx, now: number): number {
  return db
    .delete(aiChatBudget)
    .where(lt(aiChatBudget.day, utcDay(now - 86_400_000)))
    .run().changes;
}
