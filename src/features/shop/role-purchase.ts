import { and, eq } from 'drizzle-orm';
import type { Db, DbOrTx } from '../../db/index.js';
import { shopRolePurchases } from '../../db/schema.js';
import { credit, debit, getOrCreateWallet } from '../economy/index.js';
import { shopRoles, shopRoleTimerLimits } from './config.js';
import { ShopError } from './errors.js';
import { type Buyer, type Offer, sameOffer } from './offer.js';
import {
  latestPurchase,
  type RolePurchase,
  type ShopRoleItem,
  shopRoleItem,
} from './role-store.js';

/**
 * The coin side of a role purchase, each step one synchronous transaction with no Discord call:
 *
 * `pending` (paid, the role not confirmed) becomes `active` (the member has it) or `refunded`
 * (confirmed not given). `active` becomes `ended` (time up, member or role gone).
 */

/** The last purchase of the role that is not over. */
export const livePurchase = (row: RolePurchase | undefined): RolePurchase | undefined =>
  row?.status === 'pending' || row?.status === 'active' ? row : undefined;

/**
 * The token names the item's version, the last purchase and its expiry, and what the press does:
 * another purchase, a renewal or an edit by staff each make it a different offer.
 */
export function roleOffer(
  item: Pick<ShopRoleItem, 'price' | 'version'>,
  latest: Pick<RolePurchase, 'id' | 'expiresAt'> | undefined,
  mode: 'buy' | 'renew',
): Offer {
  const parts = [item.version, latest?.id ?? 0, latest?.expiresAt ?? 0];
  return {
    price: item.price,
    token: `${parts.map((part) => part.toString(36)).join('.')}.${mode}`,
  };
}

/** When a renewal bought now would run out; null for good, undefined when it is too far ahead. */
export function renewedUntil(
  item: Pick<ShopRoleItem, 'durationMs'>,
  expiresAt: number,
  now: number,
): number | null | undefined {
  if (item.durationMs === null) return null;
  const until = expiresAt + item.durationMs;
  return until <= now + shopRoles.maxAheadMs ? until : undefined;
}

export interface Paid {
  purchase: RolePurchase;
  balance: number;
}

/** Debits the price and records the purchase as `pending`: the role is not given yet. */
export function reservePurchase(
  db: Db,
  { guildId, userId }: Buyer,
  itemId: number,
  shown: Offer,
  now: number,
): Paid {
  return db.transaction((tx) => {
    const item = shopRoleItem(tx, guildId, itemId);
    if (!item) throw new ShopError('gone');
    const latest = latestPurchase(tx, { guildId, userId }, item.roleId);
    const offer = roleOffer(item, latest, 'buy');
    if (livePurchase(latest) || !sameOffer(shown, offer)) throw new ShopError('changed');
    getOrCreateWallet(tx, guildId, userId, now);
    const purchase = tx
      .insert(shopRolePurchases)
      .values({
        guildId,
        userId,
        roleId: item.roleId,
        price: item.price,
        durationMs: item.durationMs,
        status: 'pending',
        expiresAt: item.durationMs === null ? null : now + item.durationMs,
        nextTryAt: now + shopRoleTimerLimits.claimMs,
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();
    const balance = debit(tx, {
      guildId,
      userId,
      amount: item.price,
      reason: 'shop_role',
      ref: purchase.id,
      now,
    });
    return { purchase, balance };
  });
}

/** Debits the price and extends an active purchase from its current end. */
export function renewPurchase(
  db: Db,
  { guildId, userId }: Buyer,
  itemId: number,
  shown: Offer,
  now: number,
): Paid {
  return db.transaction((tx) => {
    const item = shopRoleItem(tx, guildId, itemId);
    if (!item) throw new ShopError('gone');
    const latest = latestPurchase(tx, { guildId, userId }, item.roleId);
    const offer = roleOffer(item, latest, 'renew');
    if (
      latest?.status !== 'active' ||
      latest.expiresAt === null ||
      latest.expiresAt <= now ||
      !sameOffer(shown, offer)
    ) {
      throw new ShopError('changed');
    }
    const expiresAt = renewedUntil(item, latest.expiresAt, now);
    if (expiresAt === undefined) throw new ShopError('tooFar');
    const balance = debit(tx, {
      guildId,
      userId,
      amount: item.price,
      reason: 'shop_role',
      ref: latest.id,
      now,
    });
    const purchase = tx
      .update(shopRolePurchases)
      .set({ expiresAt, nextTryAt: expiresAt, blockedAt: null, updatedAt: now })
      .where(eq(shopRolePurchases.id, latest.id))
      .returning()
      .get();
    return { purchase, balance };
  });
}

const stillPending = (id: number) =>
  and(eq(shopRolePurchases.id, id), eq(shopRolePurchases.status, 'pending'));

/** The member has the role. Undefined when the purchase was already settled. */
export function activatePurchase(db: DbOrTx, id: number, now: number): RolePurchase | undefined {
  return db.transaction((tx) => {
    const row = tx.select().from(shopRolePurchases).where(stillPending(id)).get();
    if (!row) return undefined;
    return tx
      .update(shopRolePurchases)
      .set({ status: 'active', nextTryAt: row.expiresAt, updatedAt: now })
      .where(stillPending(id))
      .returning()
      .get();
  });
}

/**
 * The role was confirmed not given: gives the coins back, once. The guard on `pending` and the
 * credit share a transaction. Undefined when the purchase was already settled.
 */
export function refundPurchase(db: DbOrTx, id: number, now: number): Paid | undefined {
  return db.transaction((tx) => {
    const purchase = tx
      .update(shopRolePurchases)
      .set({ status: 'refunded', nextTryAt: null, updatedAt: now })
      .where(stillPending(id))
      .returning()
      .get();
    if (!purchase) return undefined;
    const balance = credit(tx, {
      guildId: purchase.guildId,
      userId: purchase.userId,
      amount: purchase.price,
      reason: 'shop_role_refund',
      ref: id,
      now,
    });
    return { purchase, balance };
  });
}
