import { and, asc, eq } from 'drizzle-orm';
import type { DbOrTx } from '../../db/index.js';
import { guildAlwaysRoles } from '../../db/schema.js';
import { alwaysRoles } from './config.js';

export function alwaysRoleIds(db: DbOrTx, guildId: string): string[] {
  return db
    .select({ roleId: guildAlwaysRoles.roleId })
    .from(guildAlwaysRoles)
    .where(eq(guildAlwaysRoles.guildId, guildId))
    .orderBy(asc(guildAlwaysRoles.createdAt), asc(guildAlwaysRoles.roleId))
    .all()
    .map((row) => row.roleId);
}

export function addAlwaysRole(
  db: DbOrTx,
  guildId: string,
  roleId: string,
  now: number,
): 'added' | 'exists' | 'full' {
  const current = alwaysRoleIds(db, guildId);
  if (current.includes(roleId)) return 'exists';
  if (current.length >= alwaysRoles.max) return 'full';
  db.insert(guildAlwaysRoles).values({ guildId, roleId, createdAt: now }).run();
  return 'added';
}

export function removeAlwaysRole(db: DbOrTx, guildId: string, roleId: string): boolean {
  const result = db
    .delete(guildAlwaysRoles)
    .where(and(eq(guildAlwaysRoles.guildId, guildId), eq(guildAlwaysRoles.roleId, roleId)))
    .run();
  return result.changes > 0;
}

/** Every guild with at least one always-role. */
export function alwaysRoleGuildIds(db: DbOrTx): string[] {
  return db
    .selectDistinct({ guildId: guildAlwaysRoles.guildId })
    .from(guildAlwaysRoles)
    .orderBy(asc(guildAlwaysRoles.guildId))
    .all()
    .map((row) => row.guildId);
}
