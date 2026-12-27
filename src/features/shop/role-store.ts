import { and, asc, count, desc, eq, inArray, isNotNull, isNull, lte, min, or } from 'drizzle-orm';
import type { DbOrTx } from '../../db/index.js';
import { shopRoleItems, shopRolePurchases } from '../../db/schema.js';
import { shopRoles } from './config.js';
import type { Buyer } from './offer.js';

/**
 * The role shop's rows. Imports no feature, so the features that hand out roles can ask
 * `shopRoleTaken` without an import cycle.
 */

export type ShopRoleItem = typeof shopRoleItems.$inferSelect;
export type RolePurchase = typeof shopRolePurchases.$inferSelect;

/** What staff listed, cheapest first. */
export function shopRoleItemList(db: DbOrTx, guildId: string): ShopRoleItem[] {
  return db
    .select()
    .from(shopRoleItems)
    .where(eq(shopRoleItems.guildId, guildId))
    .orderBy(asc(shopRoleItems.price), asc(shopRoleItems.id))
    .all();
}

export function shopRoleItem(db: DbOrTx, guildId: string, id: number): ShopRoleItem | undefined {
  return db
    .select()
    .from(shopRoleItems)
    .where(and(eq(shopRoleItems.guildId, guildId), eq(shopRoleItems.id, id)))
    .get();
}

const itemOf = (guildId: string, roleId: string) =>
  and(eq(shopRoleItems.guildId, guildId), eq(shopRoleItems.roleId, roleId));

export type SetShopRoleResult =
  { kind: 'added' | 'unchanged' | 'full' } | { kind: 'changed'; previous: ShopRoleItem };

/** Lists a role, or changes its price and time: a new version, so cards showing the old one refuse. */
export function setShopRole(
  db: DbOrTx,
  input: { guildId: string; roleId: string; price: number; durationMs: number | null },
  now: number,
): SetShopRoleResult {
  const { guildId, roleId, price, durationMs } = input;
  return db.transaction((tx) => {
    const previous = tx.select().from(shopRoleItems).where(itemOf(guildId, roleId)).get();
    if (previous) {
      if (previous.price === price && previous.durationMs === durationMs) {
        return { kind: 'unchanged' };
      }
      tx.update(shopRoleItems)
        .set({ price, durationMs, version: previous.version + 1, updatedAt: now })
        .where(eq(shopRoleItems.id, previous.id))
        .run();
      return { kind: 'changed', previous };
    }
    if (shopRoleItemList(tx, guildId).length >= shopRoles.maxItems) return { kind: 'full' };
    tx.insert(shopRoleItems)
      .values({ guildId, roleId, price, durationMs, createdAt: now, updatedAt: now })
      .run();
    return { kind: 'added' };
  });
}

/** Stops selling a role; whoever bought it keeps it until their time is up. */
export function removeShopRole(
  db: DbOrTx,
  guildId: string,
  roleId: string,
): ShopRoleItem | undefined {
  return db.delete(shopRoleItems).where(itemOf(guildId, roleId)).returning().get();
}

const live = inArray(shopRolePurchases.status, ['pending', 'active']);

/** Purchases of this role that the bot still has to act on: being given, or to be taken back. */
export function liveShopPurchases(db: DbOrTx, guildId: string, roleId: string): number {
  const row = db
    .select({ n: count() })
    .from(shopRolePurchases)
    .where(
      and(
        eq(shopRolePurchases.guildId, guildId),
        eq(shopRolePurchases.roleId, roleId),
        or(
          eq(shopRolePurchases.status, 'pending'),
          and(eq(shopRolePurchases.status, 'active'), isNotNull(shopRolePurchases.expiresAt)),
        ),
      ),
    )
    .get();
  return row?.n ?? 0;
}

/**
 * The refusal for another feature asked to hand out a role the shop sells or still has to take
 * back, or undefined: members would get it for free, or lose it when a purchase runs out.
 */
export function shopRoleTaken(
  db: DbOrTx,
  guildId: string,
  roleId: string,
  as: string,
): string | undefined {
  const listed = db.select().from(shopRoleItems).where(itemOf(guildId, roleId)).get();
  if (listed) {
    return `<@&${roleId}> is sold in the role shop, so it can't be ${as}. Remove it with \`/settings shop remove\` first.`;
  }
  const waiting = liveShopPurchases(db, guildId, roleId);
  return waiting > 0
    ? `${waiting} ${waiting === 1 ? 'member still has' : 'members still have'} <@&${roleId}> from the role shop for a limited time, so it can't be ${as} yet: I would take it back when their time is up.`
    : undefined;
}

export function getPurchase(db: DbOrTx, id: number): RolePurchase | undefined {
  return db.select().from(shopRolePurchases).where(eq(shopRolePurchases.id, id)).get();
}

/** The member's last purchase of a role, whatever became of it. */
export function latestPurchase(
  db: DbOrTx,
  { guildId, userId }: Buyer,
  roleId: string,
): RolePurchase | undefined {
  return db
    .select()
    .from(shopRolePurchases)
    .where(
      and(
        eq(shopRolePurchases.guildId, guildId),
        eq(shopRolePurchases.userId, userId),
        eq(shopRolePurchases.roleId, roleId),
      ),
    )
    .orderBy(desc(shopRolePurchases.id))
    .limit(1)
    .get();
}

/** Whether the member bought this role for good and the purchase still stands, sold today or not. */
export function boughtForGood(db: DbOrTx, buyer: Buyer, roleId: string): boolean {
  const last = latestPurchase(db, buyer, roleId);
  return last?.status === 'active' && last.expiresAt === null;
}

/** Ends an active purchase without a refund; returns whether it was one. */
export function endPurchase(db: DbOrTx, id: number, now: number): boolean {
  return (
    db
      .update(shopRolePurchases)
      .set({ status: 'ended', nextTryAt: null, blockedAt: null, updatedAt: now })
      .where(and(eq(shopRolePurchases.id, id), eq(shopRolePurchases.status, 'active')))
      .run().changes === 1
  );
}

/** A member left and lost their roles with it: what they bought is over, without a refund. */
export function endPurchasesOf(db: DbOrTx, { guildId, userId }: Buyer, now: number): number {
  return db
    .update(shopRolePurchases)
    .set({ status: 'ended', nextTryAt: null, blockedAt: null, updatedAt: now })
    .where(
      and(
        eq(shopRolePurchases.guildId, guildId),
        eq(shopRolePurchases.userId, userId),
        eq(shopRolePurchases.status, 'active'),
      ),
    )
    .run().changes;
}

/** The rows the timer has to look at by `now`, the longest waiting first. */
export function duePurchases(db: DbOrTx, now: number, limit: number): RolePurchase[] {
  return db
    .select()
    .from(shopRolePurchases)
    .where(and(live, lte(shopRolePurchases.nextTryAt, now)))
    .orderBy(asc(shopRolePurchases.nextTryAt), asc(shopRolePurchases.id))
    .limit(limit)
    .all();
}

/** When the timer next has something to do, across every server; undefined when nothing waits. */
export function nextPurchaseAt(db: DbOrTx): number | undefined {
  const row = db
    .select({ at: min(shopRolePurchases.nextTryAt) })
    .from(shopRolePurchases)
    .where(and(live, isNotNull(shopRolePurchases.nextTryAt)))
    .get();
  return row?.at ?? undefined;
}

/** Looks at a purchase again at `at`, unless it was renewed or finished meanwhile. */
export function postponePurchase(db: DbOrTx, row: RolePurchase, at: number): void {
  db.update(shopRolePurchases).set({ nextTryAt: at }).where(unchanged(row)).run();
}

const unchanged = (row: RolePurchase) =>
  and(
    eq(shopRolePurchases.id, row.id),
    eq(shopRolePurchases.status, row.status),
    row.expiresAt === null
      ? isNull(shopRolePurchases.expiresAt)
      : eq(shopRolePurchases.expiresAt, row.expiresAt),
  );

/**
 * Puts off taking a role back because Discord won't allow it. Returns whether this starts a
 * blocked episode for the role (nobody else's was blocked), so staff are told once, not hourly.
 */
export function blockPurchase(db: DbOrTx, row: RolePurchase, at: number, now: number): boolean {
  return db.transaction((tx) => {
    const already = tx
      .select({ id: shopRolePurchases.id })
      .from(shopRolePurchases)
      .where(blockedWith(row))
      .limit(1)
      .get();
    tx.update(shopRolePurchases).set({ nextTryAt: at, blockedAt: now }).where(unchanged(row)).run();
    return already === undefined;
  });
}

/** The role could be taken from someone: the others blocked on it are tried at once. */
export function unblockPurchases(db: DbOrTx, row: RolePurchase, now: number): void {
  db.update(shopRolePurchases)
    .set({ nextTryAt: now, blockedAt: null })
    .where(blockedWith(row))
    .run();
}

const blockedWith = ({ guildId, roleId }: RolePurchase) =>
  and(
    eq(shopRolePurchases.guildId, guildId),
    eq(shopRolePurchases.roleId, roleId),
    eq(shopRolePurchases.status, 'active'),
    isNotNull(shopRolePurchases.blockedAt),
  );

/**
 * At startup, before any press: a purchase cut off by the restart is read again soon, once a
 * request the last process sent can no longer land.
 */
export function resumePendingPurchases(db: DbOrTx, at: number): number {
  return db
    .update(shopRolePurchases)
    .set({ nextTryAt: at })
    .where(eq(shopRolePurchases.status, 'pending'))
    .run().changes;
}
