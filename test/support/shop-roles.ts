import type { Db } from '../../src/db/index.js';
import { shopRolePurchases } from '../../src/db/schema.js';
import { setShopRole } from '../../src/features/shop/role-store.js';
import { ids } from './tickets.js';

/** Lists a role in the shop. */
export const sellRole = (db: Db, roleId: string) =>
  setShopRole(db, { guildId: ids.guild, roleId, price: 1_000, durationMs: null }, 1);

/** A role no longer sold that a member still has for a limited time. */
export const boughtRole = (db: Db, roleId: string, userId: string) =>
  db
    .insert(shopRolePurchases)
    .values({
      guildId: ids.guild,
      userId,
      roleId,
      price: 1_000,
      durationMs: 1_000,
      status: 'active',
      expiresAt: 2_000,
      createdAt: 1_000,
      updatedAt: 1_000,
    })
    .run();
