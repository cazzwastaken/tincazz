import { and, asc, eq, gte, inArray, ne } from 'drizzle-orm';
import type { DbOrTx } from '../../db/index.js';
import {
  type AntinukeMode,
  type AntinukeRoleStatus,
  antinukeQuarantineRoles,
  antinukeQuarantines,
  antinukeTrusted,
  guildSettings,
} from '../../db/schema.js';
import { guildPrefix } from '../settings/prefix.js';
import { antinukeLimits } from './config.js';

export interface AntinukeSettings {
  enabled: boolean;
  threshold: number;
  windowSeconds: number;
  mode: AntinukeMode;
}

export function antinukeSettings(db: DbOrTx, guildId: string): AntinukeSettings {
  const row = db
    .select({
      enabled: guildSettings.antinukeEnabled,
      threshold: guildSettings.antinukeThreshold,
      windowSeconds: guildSettings.antinukeWindowSeconds,
      mode: guildSettings.antinukeMode,
    })
    .from(guildSettings)
    .where(eq(guildSettings.guildId, guildId))
    .get();
  return (
    row ?? {
      enabled: false,
      threshold: antinukeLimits.defaultThreshold,
      windowSeconds: antinukeLimits.defaultWindowSeconds,
      mode: 'quarantine',
    }
  );
}

/** Saves the settings; returns the previous ones. */
export function setAntinukeSettings(
  db: DbOrTx,
  guildId: string,
  settings: AntinukeSettings,
  now: number,
): AntinukeSettings {
  const previous = antinukeSettings(db, guildId);
  const set = {
    antinukeEnabled: settings.enabled,
    antinukeThreshold: settings.threshold,
    antinukeWindowSeconds: settings.windowSeconds,
    antinukeMode: settings.mode,
    updatedAt: now,
  };
  db.insert(guildSettings)
    .values({ guildId, ...set })
    .onConflictDoUpdate({ target: guildSettings.guildId, set })
    .run();
  return previous;
}

export function trustedIds(db: DbOrTx, guildId: string): string[] {
  return db
    .select({ userId: antinukeTrusted.userId })
    .from(antinukeTrusted)
    .where(eq(antinukeTrusted.guildId, guildId))
    .orderBy(asc(antinukeTrusted.createdAt), asc(antinukeTrusted.userId))
    .all()
    .map(({ userId }) => userId);
}

export function isTrusted(db: DbOrTx, guildId: string, userId: string): boolean {
  return (
    db
      .select({ userId: antinukeTrusted.userId })
      .from(antinukeTrusted)
      .where(and(eq(antinukeTrusted.guildId, guildId), eq(antinukeTrusted.userId, userId)))
      .get() !== undefined
  );
}

export function trust(
  db: DbOrTx,
  guildId: string,
  userId: string,
  now: number,
): 'added' | 'already' | 'full' {
  return db.transaction((tx) => {
    if (isTrusted(tx, guildId, userId)) return 'already';
    if (trustedIds(tx, guildId).length >= antinukeLimits.maxTrusted) return 'full';
    tx.insert(antinukeTrusted).values({ guildId, userId, createdAt: now }).run();
    return 'added';
  });
}

/** Whether the user was trusted. */
export function untrust(db: DbOrTx, guildId: string, userId: string): boolean {
  const result = db
    .delete(antinukeTrusted)
    .where(and(eq(antinukeTrusted.guildId, guildId), eq(antinukeTrusted.userId, userId)))
    .run();
  return result.changes > 0;
}

/** The reply to a quarantined member's staff action through the bot, with the server's prefix. */
export const quarantinedText = (prefix: string) =>
  `Anti-nuke quarantined you, so your staff actions through Tincazz are refused until the server owner or an administrator holding its highest role runs \`/antinuke restore\`. If that is you, run it on yourself or send \`${prefix}antinuke restore\`.`;

/** `quarantinedText` for a server: it names the prefix that rescues a quarantined admin there. */
export function quarantinedStaffText(db: DbOrTx, guildId: string): string {
  return quarantinedText(guildPrefix(db, guildId));
}

/**
 * The refusal for a staff action by a member anti-nuke quarantined, or undefined. Every staff
 * entry point asks it (reads such as `/settings show` excepted), so a quarantine cannot be worked
 * around through the bot. The one exception is `/antinuke restore` on themselves, for someone who
 * passes that command's access check.
 */
export function quarantineRefusal(db: DbOrTx, guildId: string, userId: string): string | undefined {
  return isQuarantined(db, guildId, userId) ? quarantinedStaffText(db, guildId) : undefined;
}

export function isQuarantined(db: DbOrTx, guildId: string, userId: string): boolean {
  return (
    db
      .select({ userId: antinukeQuarantines.userId })
      .from(antinukeQuarantines)
      .where(and(eq(antinukeQuarantines.guildId, guildId), eq(antinukeQuarantines.userId, userId)))
      .get() !== undefined
  );
}

export function quarantinedUsers(db: DbOrTx, guildId: string): string[] {
  return db
    .select({ userId: antinukeQuarantines.userId })
    .from(antinukeQuarantines)
    .where(eq(antinukeQuarantines.guildId, guildId))
    .orderBy(asc(antinukeQuarantines.createdAt), asc(antinukeQuarantines.userId))
    .all()
    .map(({ userId }) => userId);
}

/** Quarantines with at least one removal plan or attempt without a final outcome. */
export function pendingQuarantines(db: DbOrTx, guildId: string): string[] {
  return db
    .selectDistinct({ userId: antinukeQuarantineRoles.userId })
    .from(antinukeQuarantineRoles)
    .where(
      and(
        eq(antinukeQuarantineRoles.guildId, guildId),
        inArray(antinukeQuarantineRoles.status, ['planned', 'attempted', 'pending']),
      ),
    )
    .orderBy(asc(antinukeQuarantineRoles.userId))
    .all()
    .map(({ userId }) => userId);
}

export interface QuarantineRole {
  roleId: string;
  status: AntinukeRoleStatus;
}

export function quarantineRoles(db: DbOrTx, guildId: string, userId: string): QuarantineRole[] {
  return db
    .select({ roleId: antinukeQuarantineRoles.roleId, status: antinukeQuarantineRoles.status })
    .from(antinukeQuarantineRoles)
    .where(
      and(eq(antinukeQuarantineRoles.guildId, guildId), eq(antinukeQuarantineRoles.userId, userId)),
    )
    .orderBy(asc(antinukeQuarantineRoles.roleId))
    .all();
}

/**
 * Roles a quarantine took or may have taken from this member: nothing may give them back until
 * `/antinuke restore`. With `since`, only those taken at or after that time.
 */
export function heldBackRoleIds(
  db: DbOrTx,
  guildId: string,
  userId: string,
  since = 0,
): Set<string> {
  const rows = db
    .select({ roleId: antinukeQuarantineRoles.roleId })
    .from(antinukeQuarantineRoles)
    .where(
      and(
        eq(antinukeQuarantineRoles.guildId, guildId),
        eq(antinukeQuarantineRoles.userId, userId),
        inArray(antinukeQuarantineRoles.status, ['attempted', 'pending', 'removed', 'unknown']),
        gte(antinukeQuarantineRoles.createdAt, since),
      ),
    )
    .all();
  return new Set(rows.map(({ roleId }) => roleId));
}

/** Roles quarantines took or may have taken from anyone else in the server. */
export function heldBackFromOthers(db: DbOrTx, guildId: string, userId: string): Set<string> {
  const rows = db
    .selectDistinct({ roleId: antinukeQuarantineRoles.roleId })
    .from(antinukeQuarantineRoles)
    .where(
      and(
        eq(antinukeQuarantineRoles.guildId, guildId),
        ne(antinukeQuarantineRoles.userId, userId),
        inArray(antinukeQuarantineRoles.status, ['attempted', 'pending', 'removed', 'unknown']),
      ),
    )
    .all();
  return new Set(rows.map(({ roleId }) => roleId));
}

/**
 * Records the quarantine and its removal plans in one transaction. An existing role outcome
 * survives planning: a later response can skip that role, or stop before dispatching the write.
 */
export function beginQuarantine(
  db: DbOrTx,
  input: { guildId: string; userId: string; roleIds: readonly string[]; now: number },
): void {
  const { guildId, userId, roleIds, now } = input;
  db.transaction((tx) => {
    tx.insert(antinukeQuarantines)
      .values({ guildId, userId, createdAt: now })
      .onConflictDoNothing()
      .run();
    for (const roleId of roleIds) {
      tx.insert(antinukeQuarantineRoles)
        .values({ guildId, userId, roleId, status: 'planned', createdAt: now })
        .onConflictDoNothing()
        .run();
    }
  });
}

/** Clears only unsent plans; previous or newly recorded attempts survive. */
export function discardUnsentQuarantineRoles(
  db: DbOrTx,
  guildId: string,
  userId: string,
  roleIds: string[],
): void {
  db.delete(antinukeQuarantineRoles)
    .where(
      and(
        eq(antinukeQuarantineRoles.guildId, guildId),
        eq(antinukeQuarantineRoles.userId, userId),
        eq(antinukeQuarantineRoles.status, 'planned'),
        inArray(antinukeQuarantineRoles.roleId, roleIds),
      ),
    )
    .run();
}

/**
 * Commits the attempt at the transport boundary, immediately before sending the request. A
 * `removed` role is one the member was given back; an attempt with no known outcome is refused.
 */
export function markQuarantineRoleAttempt(
  db: DbOrTx,
  key: { guildId: string; userId: string; roleId: string },
  now: number,
): boolean {
  return (
    db
      .update(antinukeQuarantineRoles)
      .set({ status: 'attempted', createdAt: now })
      .where(
        and(
          eq(antinukeQuarantineRoles.guildId, key.guildId),
          eq(antinukeQuarantineRoles.userId, key.userId),
          eq(antinukeQuarantineRoles.roleId, key.roleId),
          inArray(antinukeQuarantineRoles.status, ['planned', 'refused', 'removed']),
        ),
      )
      .run().changes === 1
  );
}

export function setQuarantineRoleStatus(
  db: DbOrTx,
  key: { guildId: string; userId: string; roleId: string },
  status: Extract<AntinukeRoleStatus, 'removed' | 'refused' | 'unknown'>,
): void {
  db.update(antinukeQuarantineRoles)
    .set({ status })
    .where(
      and(
        eq(antinukeQuarantineRoles.guildId, key.guildId),
        eq(antinukeQuarantineRoles.userId, key.userId),
        eq(antinukeQuarantineRoles.roleId, key.roleId),
      ),
    )
    .run();
}

/** Forgets a quarantine and its roles; returns whether there was one. */
export function endQuarantine(db: DbOrTx, guildId: string, userId: string): boolean {
  return db.transaction((tx) => {
    tx.delete(antinukeQuarantineRoles)
      .where(
        and(
          eq(antinukeQuarantineRoles.guildId, guildId),
          eq(antinukeQuarantineRoles.userId, userId),
        ),
      )
      .run();
    const result = tx
      .delete(antinukeQuarantines)
      .where(and(eq(antinukeQuarantines.guildId, guildId), eq(antinukeQuarantines.userId, userId)))
      .run();
    return result.changes > 0;
  });
}
