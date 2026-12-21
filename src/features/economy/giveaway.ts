import type { DbOrTx } from '../../db/index.js';
import { credit } from './ledger.js';
import { getOrCreateWallet } from './wallets.js';

export interface GiveawayPrizeInput {
  guildId: string;
  userId: string;
  /** Coins for this winner, minted (a staff-funded prize, not taken from anyone). */
  amount: number;
  /** The giveaway row, kept as the ledger row's `ref`. */
  giveawayId: number;
  now: number;
}

/**
 * Pays a giveaway winner their coin prize: opens the wallet when missing and credits `amount`
 * with the `giveaway` ledger reason. Runs in one transaction, nested in the caller's when given an
 * open one (the draw records winners and pays them together). Returns the balance after.
 *
 * Not a faucet (no cooldown) and not gambling income (cashback ignores it).
 */
export function creditGiveawayPrize(tx: DbOrTx, input: GiveawayPrizeInput): number {
  const { guildId, userId, amount, giveawayId, now } = input;
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    throw new RangeError(`Giveaway prize must be a positive integer, got ${amount}`);
  }
  return tx.transaction((inner) => {
    getOrCreateWallet(inner, guildId, userId, now);
    return credit(inner, { guildId, userId, amount, reason: 'giveaway', ref: giveawayId, now });
  });
}
