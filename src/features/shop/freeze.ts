import { and, eq } from 'drizzle-orm';
import type { Db } from '../../db/index.js';
import { wallets } from '../../db/schema.js';
import { debit, getOrCreateWallet, type StreakWallet } from '../economy/index.js';
import { streakFreeze } from './config.js';
import { ShopError } from './errors.js';
import { type Buyer, type Offer, sameOffer } from './offer.js';

/**
 * The token is the last daily claim: a freeze is only ever used up by one, so a card from before
 * a freeze was bought and used can't buy a second.
 */
export const freezeOffer = (wallet: StreakWallet): Offer => ({
  price: streakFreeze.price,
  token: (wallet.lastDailyAt ?? 0).toString(36),
});

/** Buys the streak freeze; throws `ShopError` or `InsufficientFundsError`. Returns the balance. */
export function buyStreakFreeze(
  db: Db,
  { guildId, userId }: Buyer,
  shown: Offer,
  now: number,
): number {
  return db.transaction((tx) => {
    const wallet = getOrCreateWallet(tx, guildId, userId, now);
    if (wallet.streakFreeze) throw new ShopError('owned');
    const offer = freezeOffer(wallet);
    if (!sameOffer(shown, offer)) throw new ShopError('changed');
    const balance = debit(tx, {
      guildId,
      userId,
      amount: offer.price,
      reason: 'shop_freeze',
      now,
    });
    tx.update(wallets)
      .set({ streakFreeze: true })
      .where(and(eq(wallets.guildId, guildId), eq(wallets.userId, userId)))
      .run();
    return balance;
  });
}
