import { and, eq, or } from 'drizzle-orm';
import type { DbOrTx } from '../../db/index.js';
import { flips, ledger, playerStats, pots, rolls, spins, wallets } from '../../db/schema.js';
import { findWallet } from './wallets.js';

/**
 * Removes a departed member from a server: wallet, stats, ledger, spins, rolls and the flips they
 * took part in, and their name on the pot. Nothing keeps their ID. Returns the coins removed
 * (their balance, for the economy log).
 */
export function purgeWallet(tx: DbOrTx, guildId: string, userId: string, _now: number): number {
  return tx.transaction((inner) => {
    const wallet = findWallet(inner, guildId, userId);
    if (!wallet) return 0;
    for (const table of [ledger, spins, rolls, playerStats, wallets]) {
      inner
        .delete(table)
        .where(and(eq(table.guildId, guildId), eq(table.userId, userId)))
        .run();
    }
    inner
      .delete(flips)
      .where(
        and(
          eq(flips.guildId, guildId),
          or(
            eq(flips.challengerId, userId),
            eq(flips.opponentId, userId),
            eq(flips.winnerId, userId),
          ),
        ),
      )
      .run();
    inner
      .update(pots)
      .set({ lastWinnerId: null, lastWonAt: null })
      .where(and(eq(pots.guildId, guildId), eq(pots.lastWinnerId, userId)))
      .run();
    return wallet.balance;
  });
}
