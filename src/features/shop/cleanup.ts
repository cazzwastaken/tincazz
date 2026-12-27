import { and, eq } from 'drizzle-orm';
import { shopRolePurchases } from '../../db/schema.js';
import type { RoleCleanup } from '../settings/cleanup.js';
import { logRoleRefunded } from './role-outcome.js';
import { refundPurchase } from './role-purchase.js';
import { removeShopRole } from './role-store.js';

/**
 * A deleted role can't be sold, given or taken back. Whoever was still waiting for it is paid
 * back; a role someone already had is gone without a refund, as when staff take it away.
 */
export const shopRoleCleanup: RoleCleanup = {
  name: 'shop role',
  columns: ['shop_role_items.role_id', 'shop_role_purchases.role_id'],
  run: (db, role, now) => {
    const { item, refunds } = db.transaction((tx) => {
      const ofRole = and(
        eq(shopRolePurchases.guildId, role.guildId),
        eq(shopRolePurchases.roleId, role.id),
      );
      const refunds = tx
        .select({ id: shopRolePurchases.id })
        .from(shopRolePurchases)
        .where(and(ofRole, eq(shopRolePurchases.status, 'pending')))
        .all()
        .flatMap(({ id }) => refundPurchase(tx, id, now)?.purchase ?? []);
      tx.delete(shopRolePurchases).where(ofRole).run();
      return { item: removeShopRole(tx, role.guildId, role.id), refunds };
    });
    for (const purchase of refunds) logRoleRefunded(purchase, 'role-deleted');
    return item
      ? [{ guildId: role.guildId, setting: 'shop_role', detail: 'role was deleted' }]
      : [];
  },
};
