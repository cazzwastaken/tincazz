import { container } from '@sapphire/framework';
import { logEconomy } from '../logs/send.js';
import { activatePurchase, type Paid, refundPurchase } from './role-purchase.js';
import type { RolePurchase } from './role-store.js';

/** Why a purchase was paid back: Discord refused it, or a fresh read showed no role. */
export type RefundCause = 'refused' | 'absent' | 'role-deleted';

/** After the commit of a purchase or a renewal. */
export function logRoleBought(purchase: RolePurchase, price: number, renewed: boolean): void {
  const { guildId, userId, roleId, expiresAt, id: purchaseId } = purchase;
  void logEconomy(guildId, {
    type: 'shop_role_bought',
    userId,
    roleId,
    price,
    purchaseId,
    renewed,
    ...(expiresAt === null ? {} : { expiresAt }),
  });
}

/** The member has the role: starts the purchase's time. Undefined when it was settled already. */
export function confirmGiven(id: number): RolePurchase | undefined {
  const purchase = activatePurchase(container.db, id, Date.now());
  if (!purchase) return undefined;
  container.shopRoleTimer?.rearm();
  logRoleBought(purchase, purchase.price, false);
  return purchase;
}

/** The member does not have the role: pays the price back, once. */
export function confirmNotGiven(id: number, cause: RefundCause): Paid | undefined {
  const paid = refundPurchase(container.db, id, Date.now());
  if (paid) logRoleRefunded(paid.purchase, cause);
  return paid;
}

export function logRoleRefunded(purchase: RolePurchase, cause: RefundCause): void {
  const { guildId, userId, roleId, price, id: purchaseId } = purchase;
  void logEconomy(guildId, {
    type: 'shop_role_refunded',
    userId,
    roleId,
    price,
    purchaseId,
    cause,
  });
}
