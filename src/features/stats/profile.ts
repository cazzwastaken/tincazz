import { and, eq } from 'drizzle-orm';
import type { DbOrTx } from '../../db/index.js';
import { playerStats } from '../../db/schema.js';
import { findWallet, streakState } from '../economy/index.js';
import { leaderboardRank } from './leaderboard.js';

export interface PlayerProfile {
  balance: number;
  /** The coins board rank; unset for an empty wallet (the board ranks only a balance above 0). */
  rank: number | undefined;
  dailyStreak: number;
  /** Holds a streak freeze (`/shop`). */
  streakFreeze: boolean;
  spins: number;
  wins: number;
  jackpots: number;
  wagered: number;
  won: number;
  biggestWin: number;
  bestOdds: number;
  flips: number;
  flipWins: number;
  flipWagered: number;
  flipWon: number;
  rolls: number;
  rollWins: number;
  rollWagered: number;
  rollWon: number;
}

/** Undefined without a wallet or after leaving. A missing `player_stats` row reads as zeros. */
export function playerProfile(
  db: DbOrTx,
  guildId: string,
  userId: string,
  now: number,
): PlayerProfile | undefined {
  const wallet = findWallet(db, guildId, userId);
  if (!wallet || wallet.departedAt !== null) {
    return undefined;
  }
  const rank = leaderboardRank(db, guildId, 'coins', userId)?.rank;
  const stats = db
    .select()
    .from(playerStats)
    .where(and(eq(playerStats.guildId, guildId), eq(playerStats.userId, userId)))
    .get();
  return {
    balance: wallet.balance,
    rank,
    dailyStreak: streakState(wallet, now).live,
    streakFreeze: wallet.streakFreeze,
    spins: stats?.spins ?? 0,
    wins: stats?.wins ?? 0,
    jackpots: stats?.jackpots ?? 0,
    wagered: stats?.wagered ?? 0,
    won: stats?.won ?? 0,
    biggestWin: stats?.biggestWin ?? 0,
    bestOdds: stats?.bestOdds ?? 0,
    flips: stats?.flips ?? 0,
    flipWins: stats?.flipWins ?? 0,
    flipWagered: stats?.flipWagered ?? 0,
    flipWon: stats?.flipWon ?? 0,
    rolls: stats?.rolls ?? 0,
    rollWins: stats?.rollWins ?? 0,
    rollWagered: stats?.rollWagered ?? 0,
    rollWon: stats?.rollWon ?? 0,
  };
}
