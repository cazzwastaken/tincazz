import { and, eq, gte, inArray, lt, sql } from 'drizzle-orm';
import type { DbOrTx } from '../../db/index.js';
import { type LedgerReason, ledger } from '../../db/schema.js';
import { cashback } from './config.js';
import { dayMs, utcDay } from './time.js';

/** Ledger reasons that count as gambling: stakes in, winnings out. */
export const gamblingReasons = [
  'bet',
  'payout',
  'pot_win',
  'flip_bet',
  'flip_win',
  'dice_bet',
  'dice_win',
] as const satisfies readonly LedgerReason[];

/** Ledger reasons that are a stake placed on a game. */
const stakeReasons = ['bet', 'flip_bet', 'dice_bet'] as const satisfies readonly LedgerReason[];

/**
 * Net coins won (positive) or lost (negative) gambling during the UTC day before `now`, and the
 * coins staked that day.
 */
export function yesterdayGambling(
  tx: DbOrTx,
  guildId: string,
  userId: string,
  now: number,
): { net: number; staked: number } {
  const start = (utcDay(now) - 1) * dayMs;
  const row = tx
    .select({
      net: sql<number>`coalesce(sum(${ledger.delta}), 0)`,
      staked: sql<number>`coalesce(sum(case when ${inArray(ledger.reason, stakeReasons)} then -${ledger.delta} else 0 end), 0)`,
    })
    .from(ledger)
    .where(
      and(
        eq(ledger.guildId, guildId),
        eq(ledger.userId, userId),
        inArray(ledger.reason, gamblingReasons),
        gte(ledger.createdAt, start),
        lt(ledger.createdAt, start + dayMs),
      ),
    )
    .get();
  return { net: row?.net ?? 0, staked: row?.staked ?? 0 };
}

/** The cashback for a day: a share of its net loss, capped by its stakes and `cashback.max`. */
export function cashbackOf({ net, staked }: { net: number; staked: number }): number {
  if (net >= 0) return 0;
  return Math.min(
    cashback.max,
    Math.floor((-net * cashback.percent) / 100),
    Math.floor((staked * cashback.stakeShareBps) / 10_000),
  );
}

/** The cashback owed on yesterday's net losses; 0 after a winning day. */
export function cashbackFor(tx: DbOrTx, guildId: string, userId: string, now: number): number {
  return cashbackOf(yesterdayGambling(tx, guildId, userId, now));
}
