import { and, asc, eq, or } from 'drizzle-orm';
import type { DbOrTx } from '../../db/index.js';
import {
  type AutoRoleTarget,
  autoRoleTargets,
  guildAutoRoles,
  guildSettings,
} from '../../db/schema.js';
import { type LogKind, logKinds } from '../logs/config.js';
import { autoRoles as autoRoleConfig } from './config.js';

const columns = {
  economy: 'economyLogChannelId',
  mod: 'modLogChannelId',
  config: 'configLogChannelId',
} as const satisfies Record<LogKind, keyof typeof guildSettings.$inferSelect>;

type LogChannelColumn = (typeof columns)[LogKind];

export type MessageLogsMode = (typeof guildSettings.$inferSelect)['messageLogsMode'];

export function logChannelId(db: DbOrTx, guildId: string, kind: LogKind): string | undefined {
  const row = db
    .select({ channelId: guildSettings[columns[kind]] })
    .from(guildSettings)
    .where(eq(guildSettings.guildId, guildId))
    .get();
  return row?.channelId ?? undefined;
}

/** Sets (or, with null, clears) a log channel and returns the previous one. */
export function setLogChannel(
  db: DbOrTx,
  guildId: string,
  kind: LogKind,
  channelId: string | null,
  now: number,
): string | undefined {
  const previous = logChannelId(db, guildId, kind);
  if (previous === (channelId ?? undefined)) return previous;
  const column = columns[kind];
  db.insert(guildSettings)
    .values({ guildId, [column]: channelId, updatedAt: now })
    .onConflictDoUpdate({
      target: guildSettings.guildId,
      set: { [column]: channelId, updatedAt: now },
    })
    .run();
  return previous;
}

/** Clears a deleted channel from every guild and kind that pointed at it. */
export function clearChannelEverywhere(
  db: DbOrTx,
  channelId: string,
  now: number,
): { guildId: string; kind: LogKind }[] {
  const rows = db
    .select({
      guildId: guildSettings.guildId,
      economyLogChannelId: guildSettings.economyLogChannelId,
      modLogChannelId: guildSettings.modLogChannelId,
      configLogChannelId: guildSettings.configLogChannelId,
    })
    .from(guildSettings)
    .where(or(...logKinds.map((kind) => eq(guildSettings[columns[kind]], channelId))))
    .all();
  const cleared: { guildId: string; kind: LogKind }[] = [];
  for (const row of rows) {
    const update: Partial<Record<LogChannelColumn, null>> = {};
    for (const kind of logKinds) {
      const column = columns[kind];
      if (row[column] !== channelId) continue;
      update[column] = null;
      cleared.push({ guildId: row.guildId, kind });
    }
    db.update(guildSettings)
      .set({ ...update, updatedAt: now })
      .where(eq(guildSettings.guildId, row.guildId))
      .run();
  }
  return cleared;
}

export function messageLogsMode(db: DbOrTx, guildId: string): MessageLogsMode {
  const row = db
    .select({ mode: guildSettings.messageLogsMode })
    .from(guildSettings)
    .where(eq(guildSettings.guildId, guildId))
    .get();
  return row?.mode ?? 'off';
}

/** Changes message logging and returns the previous mode. */
export function setMessageLogsMode(
  db: DbOrTx,
  guildId: string,
  mode: MessageLogsMode,
  now: number,
): MessageLogsMode {
  const previous = messageLogsMode(db, guildId);
  if (previous === mode) return previous;
  db.insert(guildSettings)
    .values({ guildId, messageLogsMode: mode, updatedAt: now })
    .onConflictDoUpdate({
      target: guildSettings.guildId,
      set: { messageLogsMode: mode, updatedAt: now },
    })
    .run();
  return previous;
}

/** Whether joins and leaves are posted to the mod log: off by default. */
export function joinLogs(db: DbOrTx, guildId: string): boolean {
  const row = db
    .select({ enabled: guildSettings.joinLogs })
    .from(guildSettings)
    .where(eq(guildSettings.guildId, guildId))
    .get();
  return row?.enabled ?? false;
}

/** Turns the join and leave log on or off and returns whether it was on. */
export function setJoinLogs(db: DbOrTx, guildId: string, enabled: boolean, now: number): boolean {
  const previous = joinLogs(db, guildId);
  if (previous === enabled) return previous;
  db.insert(guildSettings)
    .values({ guildId, joinLogs: enabled, updatedAt: now })
    .onConflictDoUpdate({
      target: guildSettings.guildId,
      set: { joinLogs: enabled, updatedAt: now },
    })
    .run();
  return previous;
}

export function jackpotRoleId(db: DbOrTx, guildId: string): string | undefined {
  const row = db.select().from(guildSettings).where(eq(guildSettings.guildId, guildId)).get();
  return row?.gambaJackpotRoleId ?? undefined;
}

/** Sets (or, with null, clears) the gamba jackpot role and returns the previous one. */
export function setJackpotRole(
  db: DbOrTx,
  guildId: string,
  roleId: string | null,
  now: number,
): string | undefined {
  const previous = jackpotRoleId(db, guildId);
  db.insert(guildSettings)
    .values({ guildId, gambaJackpotRoleId: roleId, updatedAt: now })
    .onConflictDoUpdate({
      target: guildSettings.guildId,
      set: { gambaJackpotRoleId: roleId, updatedAt: now },
    })
    .run();
  return previous;
}

/** Clears the jackpot role when it is the (deleted) role given, and says whether it was. */
export function clearJackpotRoleIf(
  db: DbOrTx,
  guildId: string,
  roleId: string,
  now: number,
): boolean {
  if (jackpotRoleId(db, guildId) !== roleId) return false;
  setJackpotRole(db, guildId, null, now);
  return true;
}

export function autoRoles(db: DbOrTx, guildId: string, target: AutoRoleTarget): string[] {
  return db
    .select({ roleId: guildAutoRoles.roleId })
    .from(guildAutoRoles)
    .where(and(eq(guildAutoRoles.guildId, guildId), eq(guildAutoRoles.target, target)))
    .orderBy(asc(guildAutoRoles.createdAt), asc(guildAutoRoles.roleId))
    .all()
    .map((row) => row.roleId);
}

export function addAutoRole(
  db: DbOrTx,
  guildId: string,
  roleId: string,
  target: AutoRoleTarget,
  now: number,
): 'added' | 'exists' | 'full' {
  const current = autoRoles(db, guildId, target);
  if (current.includes(roleId)) return 'exists';
  if (current.length >= autoRoleConfig.maxPerTarget) return 'full';
  db.insert(guildAutoRoles).values({ guildId, roleId, target, createdAt: now }).run();
  return 'added';
}

export function removeAutoRole(
  db: DbOrTx,
  guildId: string,
  roleId: string,
  target: AutoRoleTarget,
): boolean {
  const result = db
    .delete(guildAutoRoles)
    .where(
      and(
        eq(guildAutoRoles.guildId, guildId),
        eq(guildAutoRoles.roleId, roleId),
        eq(guildAutoRoles.target, target),
      ),
    )
    .run();
  return result.changes > 0;
}

/** Removes a (deleted) role from every list and returns the targets it was on. */
export function removeRoleEverywhere(
  db: DbOrTx,
  guildId: string,
  roleId: string,
): AutoRoleTarget[] {
  const removed: AutoRoleTarget[] = [];
  for (const target of autoRoleTargets) {
    if (removeAutoRole(db, guildId, roleId, target)) removed.push(target);
  }
  return removed;
}

/** What the moderation commands do about DMs when staff don't say: notify the member, and include the reason. */
export interface ModerationDmDefaults {
  notify: boolean;
  includeReason: boolean;
}

export function moderationDmDefaults(db: DbOrTx, guildId: string): ModerationDmDefaults {
  const row = db
    .select({ notify: guildSettings.modDmNotify, includeReason: guildSettings.modDmReason })
    .from(guildSettings)
    .where(eq(guildSettings.guildId, guildId))
    .get();
  return row ?? { notify: true, includeReason: true };
}

/** Changes the given DM defaults and returns the previous ones. */
export function setModerationDmDefaults(
  db: DbOrTx,
  guildId: string,
  change: Partial<ModerationDmDefaults>,
  now: number,
): ModerationDmDefaults {
  const previous = moderationDmDefaults(db, guildId);
  const set = {
    ...(change.notify === undefined ? {} : { modDmNotify: change.notify }),
    ...(change.includeReason === undefined ? {} : { modDmReason: change.includeReason }),
  };
  db.insert(guildSettings)
    .values({ guildId, ...set, updatedAt: now })
    .onConflictDoUpdate({ target: guildSettings.guildId, set: { ...set, updatedAt: now } })
    .run();
  return previous;
}
