import { and, eq } from 'drizzle-orm';
import type { Db, DbOrTx } from '../../db/index.js';
import { shopCosmetics } from '../../db/schema.js';
import { debit, getOrCreateWallet } from '../economy/index.js';
import type { PlayerLook } from '../ui/index.js';
import { type Cosmetic, findCosmetic } from './catalogue.js';
import { ShopError } from './errors.js';
import { type Buyer, type Offer, sameOffer } from './offer.js';

const ownedBy = ({ guildId, userId }: Buyer) =>
  and(eq(shopCosmetics.guildId, guildId), eq(shopCosmetics.userId, userId));

/** Every cosmetic the member bought, by item ID, and whether it is worn. */
export function ownedCosmetics(db: DbOrTx, buyer: Buyer): Map<string, boolean> {
  const rows = db
    .select({ itemId: shopCosmetics.itemId, equipped: shopCosmetics.equipped })
    .from(shopCosmetics)
    .where(ownedBy(buyer))
    .all();
  return new Map(rows.map(({ itemId, equipped }) => [itemId, equipped]));
}

/** Cosmetics are bought once and never lost, so owning one is all an old card can miss. */
export const cosmeticOffer = ({ price }: Cosmetic): Offer => ({ price, token: '0' });

/** Buys a cosmetic and wears it; throws `ShopError` or `InsufficientFundsError`. */
export function buyCosmetic(
  db: Db,
  buyer: Buyer,
  itemId: string,
  shown: Offer,
  now: number,
): number {
  const item = findCosmetic(itemId);
  if (!item) throw new ShopError('gone');
  const { guildId, userId } = buyer;
  return db.transaction((tx) => {
    if (ownedCosmetics(tx, buyer).has(item.id)) throw new ShopError('owned');
    const offer = cosmeticOffer(item);
    if (!sameOffer(shown, offer)) throw new ShopError('changed');
    getOrCreateWallet(tx, guildId, userId, now);
    const balance = debit(tx, {
      guildId,
      userId,
      amount: offer.price,
      reason: 'shop_cosmetic',
      note: item.id,
      now,
    });
    tx.insert(shopCosmetics)
      .values({
        guildId,
        userId,
        itemId: item.id,
        kind: item.kind,
        pricePaid: offer.price,
        boughtAt: now,
      })
      .run();
    wearCosmetic(tx, buyer, item.id, true);
    return balance;
  });
}

/** Puts an owned cosmetic on, in place of the one of its kind worn before, or takes it off. */
export function wearCosmetic(db: DbOrTx, buyer: Buyer, itemId: string, on: boolean): void {
  const item = findCosmetic(itemId);
  if (!item) throw new ShopError('gone');
  db.transaction((tx) => {
    if (!ownedCosmetics(tx, buyer).has(item.id)) throw new ShopError('notOwned');
    // Taking one off must not undo a choice made since on another card.
    const worn = on ? eq(shopCosmetics.kind, item.kind) : eq(shopCosmetics.itemId, item.id);
    tx.update(shopCosmetics)
      .set({ equipped: false })
      .where(and(ownedBy(buyer), worn))
      .run();
    if (!on) return;
    tx.update(shopCosmetics)
      .set({ equipped: true })
      .where(and(ownedBy(buyer), eq(shopCosmetics.itemId, item.id)))
      .run();
  });
}

/** What the member wears on `/balance` and `/stats`; items no longer in the catalogue are left out. */
export function equippedLook(db: DbOrTx, guildId: string, userId: string): PlayerLook {
  const look: PlayerLook = {};
  for (const [itemId, equipped] of ownedCosmetics(db, { guildId, userId })) {
    const item = equipped ? findCosmetic(itemId) : undefined;
    if (item?.kind === 'accent') look.accent = item.color;
    else if (item?.kind === 'title') look.title = item.name;
    else if (item?.kind === 'badge') look.badge = item.emoji;
  }
  return look;
}
