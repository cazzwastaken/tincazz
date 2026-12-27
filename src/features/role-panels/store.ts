import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import type { Db, DbOrTx } from '../../db/index.js';
import {
  type RolePanelMode,
  type RolePanelStyle,
  rolePanelRoles,
  rolePanels,
} from '../../db/schema.js';
import { rolePanelLimits } from './config.js';

export type RolePanel = typeof rolePanels.$inferSelect;
export type RolePanelRole = typeof rolePanelRoles.$inferSelect;

export interface RolePanelInput {
  channelId: string;
  title: string;
  description: string;
  style: RolePanelStyle;
  mode: RolePanelMode;
}

const thePanel = (guildId: string, panelId: number) =>
  and(eq(rolePanels.guildId, guildId), eq(rolePanels.id, panelId));

const theRole = (guildId: string, roleId: string) =>
  and(eq(rolePanelRoles.guildId, guildId), eq(rolePanelRoles.roleId, roleId));

export function rolePanelList(db: DbOrTx, guildId: string): RolePanel[] {
  return db
    .select()
    .from(rolePanels)
    .where(eq(rolePanels.guildId, guildId))
    .orderBy(asc(rolePanels.id))
    .all();
}

export function getRolePanel(db: DbOrTx, guildId: string, panelId: number): RolePanel | undefined {
  return db.select().from(rolePanels).where(thePanel(guildId, panelId)).get();
}

/** Every panel, for the startup check. */
export function rolePanelKeys(db: DbOrTx): { guildId: string; panelId: number }[] {
  return db.select({ guildId: rolePanels.guildId, panelId: rolePanels.id }).from(rolePanels).all();
}

/** A new panel, not posted yet (no message) and without roles, or `full` at the server's limit. */
export function createRolePanel(
  db: DbOrTx,
  guildId: string,
  input: RolePanelInput,
  now: number,
): RolePanel | 'full' {
  if (rolePanelList(db, guildId).length >= rolePanelLimits.maxPanels) return 'full';
  return db
    .insert(rolePanels)
    .values({
      guildId,
      id: sql<number>`(select coalesce(max(${rolePanels.id}), 0) + 1 from ${rolePanels} where ${rolePanels.guildId} = ${guildId})`,
      ...input,
      createdAt: now,
      updatedAt: now,
    })
    .returning()
    .get();
}

export function updateRolePanel(
  db: DbOrTx,
  guildId: string,
  panelId: number,
  patch: Partial<RolePanelInput & { messageId: string | null }>,
  now: number,
): RolePanel | undefined {
  return db
    .update(rolePanels)
    .set({ ...patch, updatedAt: now })
    .where(thePanel(guildId, panelId))
    .returning()
    .get();
}

/**
 * Puts a panel back as `previous` after its move to another channel could not be posted, unless it
 * was posted, moved or edited since `moved` was saved. Returns whether it did.
 */
export function undoRolePanelMove(
  db: DbOrTx,
  moved: RolePanel,
  previous: RolePanel,
  now: number,
): boolean {
  const { channelId, messageId, title, description, style, mode } = previous;
  return (
    db
      .update(rolePanels)
      .set({ channelId, messageId, title, description, style, mode, updatedAt: now })
      .where(
        and(
          thePanel(moved.guildId, moved.id),
          eq(rolePanels.channelId, moved.channelId),
          isNull(rolePanels.messageId),
          eq(rolePanels.updatedAt, moved.updatedAt),
        ),
      )
      .run().changes > 0
  );
}

/**
 * Stores a newly posted panel's message, only while the panel is still where it was posted and
 * still shows the message `previous` (undefined: none), so a move or a newer post wins.
 */
export function setRolePanelMessage(
  db: DbOrTx,
  guildId: string,
  panelId: number,
  where: { channelId: string; previous: string | undefined },
  messageId: string,
  now: number,
): boolean {
  return (
    db
      .update(rolePanels)
      .set({ messageId, updatedAt: now })
      .where(
        and(
          thePanel(guildId, panelId),
          eq(rolePanels.channelId, where.channelId),
          where.previous === undefined
            ? isNull(rolePanels.messageId)
            : eq(rolePanels.messageId, where.previous),
        ),
      )
      .run().changes > 0
  );
}

/** Deletes a panel and what it offers; members keep the roles they picked. Returns the panel. */
export function deleteRolePanel(db: Db, guildId: string, panelId: number): RolePanel | undefined {
  return db.transaction((tx) => {
    tx.delete(rolePanelRoles)
      .where(and(eq(rolePanelRoles.guildId, guildId), eq(rolePanelRoles.panelId, panelId)))
      .run();
    return tx.delete(rolePanels).where(thePanel(guildId, panelId)).returning().get();
  });
}

/** Deletes every panel in a channel, with what it offers; returns them. Run in a transaction. */
export function deleteRolePanelsIn(tx: DbOrTx, channelId: string): RolePanel[] {
  const gone = tx.delete(rolePanels).where(eq(rolePanels.channelId, channelId)).returning().all();
  for (const { guildId, id } of gone) {
    tx.delete(rolePanelRoles)
      .where(and(eq(rolePanelRoles.guildId, guildId), eq(rolePanelRoles.panelId, id)))
      .run();
  }
  return gone;
}

/** The roles a panel offers, in order. */
export function rolePanelRoleList(db: DbOrTx, guildId: string, panelId: number): RolePanelRole[] {
  return db
    .select()
    .from(rolePanelRoles)
    .where(and(eq(rolePanelRoles.guildId, guildId), eq(rolePanelRoles.panelId, panelId)))
    .orderBy(asc(rolePanelRoles.position))
    .all();
}

/** Every role any panel of the server offers. */
export function guildRolePanelRoles(db: DbOrTx, guildId: string): RolePanelRole[] {
  return db
    .select()
    .from(rolePanelRoles)
    .where(eq(rolePanelRoles.guildId, guildId))
    .orderBy(asc(rolePanelRoles.panelId), asc(rolePanelRoles.position))
    .all();
}

/** The panel entry of a role; a role is on one panel at most. */
export function getRolePanelRole(
  db: DbOrTx,
  guildId: string,
  roleId: string,
): RolePanelRole | undefined {
  return db.select().from(rolePanelRoles).where(theRole(guildId, roleId)).get();
}

/** Puts a role last on a panel. The caller has checked that no panel offers it yet. */
export function addRolePanelRole(
  db: DbOrTx,
  input: Omit<RolePanelRole, 'position'>,
): RolePanelRole | 'full' {
  const roles = rolePanelRoleList(db, input.guildId, input.panelId);
  if (roles.length >= rolePanelLimits.maxRoles) return 'full';
  return db
    .insert(rolePanelRoles)
    .values({ ...input, position: (roles.at(-1)?.position ?? 0) + 1 })
    .returning()
    .get();
}

export function updateRolePanelRole(
  db: DbOrTx,
  guildId: string,
  roleId: string,
  patch: Partial<Pick<RolePanelRole, 'label' | 'emoji'>>,
): RolePanelRole | undefined {
  return db.update(rolePanelRoles).set(patch).where(theRole(guildId, roleId)).returning().get();
}

/** Takes a role off its panel; members who have it keep it. Returns the entry. */
export function removeRolePanelRole(
  db: DbOrTx,
  guildId: string,
  roleId: string,
): RolePanelRole | undefined {
  return db.delete(rolePanelRoles).where(theRole(guildId, roleId)).returning().get();
}

// What other features ask before they use a channel or a role

/** Why a role panel's channel can't also be `as` (another feature's), or undefined. */
export function rolePanelChannelTaken(
  db: DbOrTx,
  guildId: string,
  channelId: string,
  as: string,
): string | undefined {
  const panel = db
    .select({ id: rolePanels.id })
    .from(rolePanels)
    .where(and(eq(rolePanels.guildId, guildId), eq(rolePanels.channelId, channelId)))
    .get();
  return panel ? `<#${channelId}> holds a role panel, so it can't be ${as}.` : undefined;
}

/** Why a role members can give themselves on a panel can't be `as`, or undefined. */
export function rolePanelRoleTaken(
  db: DbOrTx,
  guildId: string,
  roleId: string,
  as: string,
): string | undefined {
  return getRolePanelRole(db, guildId, roleId)
    ? `<@&${roleId}> is on a role panel, where members give it to themselves, so it can't be ${as}. Take it off with \`/rolepanels role remove\` first.`
    : undefined;
}
