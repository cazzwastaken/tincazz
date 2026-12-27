import { and, eq } from 'drizzle-orm';
import type { Db } from '../../db/index.js';
import { wallets } from '../../db/schema.js';
import { cashbackFor } from './cashback.js';
import { daily } from './config.js';
import { AlreadyClaimedError } from './errors.js';
import { credit } from './ledger.js';
import { streakState } from './streak.js';
import { dayMs, utcDay } from './time.js';
import { getOrCreateWallet } from './wallets.js';

export function dailyAmount(streak: number): number {
  return daily.base + daily.perStreakDay * Math.min(streak, daily.streakCap);
}

export interface DailyResult {
  amount: number;
  /** Cashback on yesterday's gambling losses, paid as its own ledger row; 0 if none. */
  cashback: number;
  balance: number;
  streak: number;
  /** This claim used up the streak freeze to cover the day missed before it. */
  freezeUsed: boolean;
  nextAt: number;
}

export function claimDaily(db: Db, guildId: string, userId: string, now: number): DailyResult {
  return db.transaction((tx) => {
    const wallet = getOrCreateWallet(tx, guildId, userId, now);
    const state = streakState(wallet, now);
    if (state.claimedToday) throw new AlreadyClaimedError(state.nextAt);
    const { next: streak, usesFreeze: freezeUsed } = state;
    const amount = dailyAmount(streak);
    let balance = credit(tx, { guildId, userId, amount, reason: 'daily', now });
    const cashback = cashbackFor(tx, guildId, userId, now);
    if (cashback > 0) {
      balance = credit(tx, { guildId, userId, amount: cashback, reason: 'cashback', now });
    }
    tx.update(wallets)
      .set({
        dailyStreak: streak,
        lastDailyAt: now,
        ...(freezeUsed ? { streakFreeze: false } : {}),
      })
      .where(and(eq(wallets.guildId, guildId), eq(wallets.userId, userId)))
      .run();
    const nextAt = (utcDay(now) + 1) * dayMs;
    return { amount, cashback, balance, streak, freezeUsed, nextAt };
  });
}
