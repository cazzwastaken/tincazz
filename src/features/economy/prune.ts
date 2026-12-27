import { and, eq } from 'drizzle-orm';
import type { DbOrTx } from '../../db/index.js';
import {
  flips,
  ledger,
  playerStats,
  pots,
  rolls,
  shopCosmetics,
  shopRolePurchases,
  spins,
  wallets,
} from '../../db/schema.js';
import { findWallet } from './wallets.js';

/**
 * Removes a departed member from a server: wallet, stats, ledger, shop purchases, spins, rolls and
 * the flips they took part in, and their name on the pot. Coins they gave or took as staff stay in
 * the other members' ledgers with their ID (`actor_id`) until retention deletes those rows. Returns
 * the coins removed (their balance, for the economy log).
 */
export function purgeWallet(tx: DbOrTx, guildId: string, userId: string, _now: number): number {
  return tx.transaction((inner) => {
    const wallet = findWallet(inner, guildId, userId);
    if (!wallet) return 0;
    for (const table of [
      ledger,
      spins,
      rolls,
      playerStats,
      shopCosmetics,
      shopRolePurchases,
      wallets,
    ]) {
      inner
        .delete(table)
        .where(and(eq(table.guildId, guildId), eq(table.userId, userId)))
        .run();
    }
    // One delete per indexed column, not an OR: the winner is always one of the two.
    for (const player of [flips.challengerId, flips.opponentId]) {
      inner
        .delete(flips)
        .where(and(eq(flips.guildId, guildId), eq(player, userId)))
        .run();
    }
    inner
      .update(pots)
      .set({ lastWinnerId: null, lastWonAt: null })
      .where(and(eq(pots.guildId, guildId), eq(pots.lastWinnerId, userId)))
      .run();
    return wallet.balance;
  });
}
