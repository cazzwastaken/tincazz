import { and, asc, eq, sql } from 'drizzle-orm';
import type { DbOrTx } from '../../db/index.js';
import { type giveawayBlockKinds, giveawayBlocks, guildSettings } from '../../db/schema.js';

/** A server's giveaway settings (`/settings giveaways`). */
export interface GiveawaySettings {
  /** Members with this role host and manage giveaways without Manage Messages. */
  managerRoleId: string | null;
  /** The role a new giveaway pings unless its host picks another. */
  pingRoleId: string | null;
  /** Whether winners also get a DM (best effort) besides the announcement. */
  dmWinners: boolean;
  /** Whether new giveaways give the loyalty bonus unless the host picks otherwise. */
  loyalty: boolean;
}

/** Who a server can block from every giveaway. */
export type GiveawayBlockKind = (typeof giveawayBlockKinds)[number];

/** The most members and roles one server can block from its giveaways. */
export const giveawayBlockLimits = {
  user: 50,
  role: 25,
} as const satisfies Record<GiveawayBlockKind, number>;

export function giveawaySettings(db: DbOrTx, guildId: string): GiveawaySettings {
  const row = db
    .select({
      managerRoleId: guildSettings.giveawayManagerRoleId,
      pingRoleId: guildSettings.giveawayPingRoleId,
      dmWinners: guildSettings.giveawayDmWinners,
      loyalty: guildSettings.giveawayLoyalty,
    })
    .from(guildSettings)
    .where(eq(guildSettings.guildId, guildId))
    .get();
  return row ?? { managerRoleId: null, pingRoleId: null, dmWinners: false, loyalty: false };
}

/** The `guild_settings` column of each giveaway setting. */
const columns = {
  managerRoleId: 'giveawayManagerRoleId',
  pingRoleId: 'giveawayPingRoleId',
  dmWinners: 'giveawayDmWinners',
  loyalty: 'giveawayLoyalty',
} as const satisfies Record<keyof GiveawaySettings, keyof typeof guildSettings.$inferInsert>;

/**
 * Changes the given giveaway settings (a null role clears it) and returns the previous ones.
 * Nothing is written when no value changes.
 */
export function setGiveawaySettings(
  db: DbOrTx,
  guildId: string,
  change: Partial<GiveawaySettings>,
  now: number,
): GiveawaySettings {
  const previous = giveawaySettings(db, guildId);
  const set: Partial<typeof guildSettings.$inferInsert> = {};
  for (const key of Object.keys(columns) as (keyof GiveawaySettings)[]) {
    const value = change[key];
    if (value === undefined || value === previous[key]) continue;
    Object.assign(set, { [columns[key]]: value });
  }
  if (Object.keys(set).length === 0) return previous;
  db.insert(guildSettings)
    .values({ guildId, ...set, updatedAt: now })
    .onConflictDoUpdate({ target: guildSettings.guildId, set: { ...set, updatedAt: now } })
    .run();
  return previous;
}

/** Everyone the server blocks from its giveaways, for the entry and draw checks. */
export function giveawayBlocklist(
  db: DbOrTx,
  guildId: string,
): { userIds: Set<string>; roleIds: Set<string> } {
  const userIds = new Set<string>();
  const roleIds = new Set<string>();
  for (const { kind, targetId } of db
    .select({ kind: giveawayBlocks.kind, targetId: giveawayBlocks.targetId })
    .from(giveawayBlocks)
    .where(eq(giveawayBlocks.guildId, guildId))
    .all()) {
    (kind === 'user' ? userIds : roleIds).add(targetId);
  }
  return { userIds, roleIds };
}

/** The blocked members or roles, in the order they were blocked. */
export function giveawayBlockedIds(db: DbOrTx, guildId: string, kind: GiveawayBlockKind): string[] {
  return db
    .select({ targetId: giveawayBlocks.targetId })
    .from(giveawayBlocks)
    .where(and(eq(giveawayBlocks.guildId, guildId), eq(giveawayBlocks.kind, kind)))
    .orderBy(asc(sql`rowid`))
    .all()
    .map((row) => row.targetId);
}

/** Blocks a member or role from every giveaway of the server; blocking it again changes nothing. */
export function blockFromGiveaways(
  db: DbOrTx,
  guildId: string,
  kind: GiveawayBlockKind,
  targetId: string,
): 'added' | 'exists' | 'full' {
  const current = giveawayBlockedIds(db, guildId, kind);
  if (current.includes(targetId)) return 'exists';
  if (current.length >= giveawayBlockLimits[kind]) return 'full';
  db.insert(giveawayBlocks).values({ guildId, kind, targetId }).onConflictDoNothing().run();
  return 'added';
}

/** Lifts a block; false when it wasn't blocked. */
export function unblockFromGiveaways(
  db: DbOrTx,
  guildId: string,
  kind: GiveawayBlockKind,
  targetId: string,
): boolean {
  const result = db
    .delete(giveawayBlocks)
    .where(
      and(
        eq(giveawayBlocks.guildId, guildId),
        eq(giveawayBlocks.kind, kind),
        eq(giveawayBlocks.targetId, targetId),
      ),
    )
    .run();
  return result.changes > 0;
}

/** Which giveaway settings a deleted role was removed from. */
export type GiveawayRoleSetting = 'manager' | 'ping' | 'blocked';

/**
 * Clears a deleted role from the giveaway settings (manager role, ping role, blocked roles) so
 * none of them points at a role that no longer exists, and says which it was in.
 */
export function clearGiveawayRole(
  db: DbOrTx,
  guildId: string,
  roleId: string,
  now: number,
): GiveawayRoleSetting[] {
  const cleared: GiveawayRoleSetting[] = [];
  const settings = giveawaySettings(db, guildId);
  const change: Partial<GiveawaySettings> = {};
  if (settings.managerRoleId === roleId) {
    change.managerRoleId = null;
    cleared.push('manager');
  }
  if (settings.pingRoleId === roleId) {
    change.pingRoleId = null;
    cleared.push('ping');
  }
  setGiveawaySettings(db, guildId, change, now);
  if (unblockFromGiveaways(db, guildId, 'role', roleId)) cleared.push('blocked');
  return cleared;
}

/** A `/settings giveaways` change, logged as one `giveaway_settings_changed` config event. */
export type GiveawaySettingsChange =
  | { kind: 'manager_role' | 'ping_role'; roleId: string | null; previousRoleId: string | null }
  | { kind: 'dm_winners' | 'loyalty'; enabled: boolean }
  | { kind: 'blocked' | 'unblocked'; target: GiveawayBlockKind; id: string };

const mention = (target: GiveawayBlockKind, id: string) =>
  target === 'user' ? `<@${id}>` : `<@&${id}>`;

/** A giveaway settings change's log card title and lines; `actor` is the mention that starts them. */
export function giveawaySettingsChangeText(
  change: GiveawaySettingsChange,
  actor: string,
): { title: string; lines: string[] } {
  switch (change.kind) {
    case 'manager_role':
      return change.roleId
        ? {
            title: 'Giveaway manager role set',
            lines: [
              `${actor} let <@&${change.roleId}> host and manage giveaways without Manage Messages`,
              ...(change.previousRoleId ? [`Previously <@&${change.previousRoleId}>`] : []),
            ],
          }
        : {
            title: 'Giveaway manager role cleared',
            lines: [
              `${actor} cleared the giveaway manager role${change.previousRoleId ? ` <@&${change.previousRoleId}>` : ''}: only staff with Manage Messages host giveaways`,
            ],
          };
    case 'ping_role':
      return change.roleId
        ? {
            title: 'Giveaway ping role set',
            lines: [
              `${actor} made new giveaways ping <@&${change.roleId}> unless the host picks another role`,
              ...(change.previousRoleId ? [`Previously <@&${change.previousRoleId}>`] : []),
            ],
          }
        : {
            title: 'Giveaway ping role cleared',
            lines: [
              `${actor} cleared the giveaway ping role${change.previousRoleId ? ` <@&${change.previousRoleId}>` : ''}: new giveaways ping nobody unless the host picks a role`,
            ],
          };
    case 'dm_winners':
      return {
        title: change.enabled ? 'Giveaway winner DMs on' : 'Giveaway winner DMs off',
        lines: [
          change.enabled
            ? `${actor} turned winner DMs on: giveaway winners also get a DM`
            : `${actor} turned winner DMs off: giveaway winners only see the announcement`,
        ],
      };
    case 'loyalty':
      return {
        title: change.enabled ? 'Giveaway loyalty bonus on' : 'Giveaway loyalty bonus off',
        lines: [
          `${actor} turned the loyalty bonus ${change.enabled ? 'on' : 'off'} by default for giveaways created from now on; a host can override it with \`loyalty\``,
        ],
      };
    case 'blocked':
      return {
        title: 'Giveaway block added',
        lines: [
          `${actor} blocked ${mention(change.target, change.id)} from every giveaway${change.target === 'role' ? ' (members holding it cannot enter or win)' : ''}`,
        ],
      };
    case 'unblocked':
      return {
        title: 'Giveaway block lifted',
        lines: [`${actor} let ${mention(change.target, change.id)} enter giveaways again`],
      };
  }
}

/**
 * Why a giveaway ping role pings nobody, for `/settings show` and `/settings giveaways set`:
 * deleted, or neither mentionable nor pingable with the bot's Mention Everyone.
 */
export function giveawayPingRoleProblem(
  role: { mentionable: boolean } | undefined,
  botMentionsEveryone: boolean,
): string | undefined {
  if (!role) return 'role no longer exists';
  if (!role.mentionable && !botMentionsEveryone) {
    return "it can't be mentioned, so giveaways don't ping it: turn on **Allow anyone to @mention this role** in its settings";
  }
  return undefined;
}
