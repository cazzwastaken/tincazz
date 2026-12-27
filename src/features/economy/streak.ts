import { dayMs, utcDay } from './time.js';

/** What the streak is worked out from; a wallet row has all three. */
export interface StreakWallet {
  dailyStreak: number;
  lastDailyAt: number | null;
  streakFreeze: boolean;
}

export interface StreakState {
  /** Today's daily is taken: the next one opens at `nextAt`. */
  claimedToday: boolean;
  /** When the next daily opens (now or earlier while one is open). */
  nextAt: number;
  /** The streak as it stands (stats, the bailout bonus): 0 once it can no longer continue. */
  live: number;
  /** The streak the next claim reaches. */
  next: number;
  /** Whether that claim uses up the freeze. */
  usesFreeze: boolean;
}

/**
 * The one rule for the daily streak, in UTC days since the last claim: today it is claimed, the
 * day after a claim continues it, and with one day missed only a held freeze does. With more days
 * missed the streak starts over and the freeze is kept. Everything that shows, pays or advances
 * the streak asks here, so they agree at every midnight.
 */
export function streakState(wallet: StreakWallet, now: number): StreakState {
  if (wallet.lastDailyAt === null) {
    return { claimedToday: false, nextAt: now, live: 0, next: 1, usesFreeze: false };
  }
  const lastDay = utcDay(wallet.lastDailyAt);
  const days = utcDay(now) - lastDay;
  const usesFreeze = days === 2 && wallet.streakFreeze;
  const alive = days <= 1 || usesFreeze;
  return {
    claimedToday: days <= 0,
    nextAt: (lastDay + 1) * dayMs,
    live: alive ? wallet.dailyStreak : 0,
    next: alive ? wallet.dailyStreak + 1 : 1,
    usesFreeze,
  };
}
