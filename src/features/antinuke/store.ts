import { and, asc, eq, inArray } from 'drizzle-orm';
import type { DbOrTx } from '../../db/index.js';
import {
  type AntinukeMode,
  type AntinukeRoleStatus,
  antinukeQuarantineRoles,
  antinukeQuarantines,
  antinukeTrusted,
  guildSettings,
} from '../../db/schema.js';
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

/** The reply to a quarantined member's staff action through the bot. */
export const quarantinedStaffText =
  'Anti-nuke quarantined you, so your staff actions through Tincazz are refused until the server owner runs `/antinuke restore`.';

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

/** Quarantines with at least one reserved removal whose outcome never reached the database. */
export function pendingQuarantines(db: DbOrTx, guildId: string): string[] {
  return db
    .selectDistinct({ userId: antinukeQuarantineRoles.userId })
    .from(antinukeQuarantineRoles)
    .where(
      and(
        eq(antinukeQuarantineRoles.guildId, guildId),
        eq(antinukeQuarantineRoles.status, 'pending'),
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
 * Roles a quarantine took or may have taken from this member: nothing may give them back until the
 * owner restores them.
 */
export function heldBackRoleIds(db: DbOrTx, guildId: string, userId: string): Set<string> {
  const rows = db
    .select({ roleId: antinukeQuarantineRoles.roleId })
    .from(antinukeQuarantineRoles)
    .where(
      and(
        eq(antinukeQuarantineRoles.guildId, guildId),
        eq(antinukeQuarantineRoles.userId, userId),
        inArray(antinukeQuarantineRoles.status, ['pending', 'removed', 'unknown']),
      ),
    )
    .all();
  return new Set(rows.map(({ roleId }) => roleId));
}

/**
 * Records the quarantine and the roles about to be removed, as `pending`, in one transaction
 * before any of them is sent to Discord. A role from an earlier quarantine is reset to `pending`:
 * the member holds it again, so removing it is a new write, not a replay.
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
        .values({ guildId, userId, roleId, status: 'pending', createdAt: now })
        .onConflictDoUpdate({
          target: [
            antinukeQuarantineRoles.guildId,
            antinukeQuarantineRoles.userId,
            antinukeQuarantineRoles.roleId,
          ],
          set: { status: 'pending', createdAt: now },
        })
        .run();
    }
  });
}

/** Drops new reservations and restores old ones for requests this response never sent. */
export function discardUnsentQuarantineRoles(
  db: DbOrTx,
  input: {
    guildId: string;
    userId: string;
    roleIds: readonly string[];
    now: number;
    previous: readonly QuarantineRole[];
  },
): void {
  const { guildId, userId, roleIds, now, previous } = input;
  const newRoles = new Set(roleIds);
  db.transaction((tx) => {
    const current = and(
      eq(antinukeQuarantineRoles.guildId, guildId),
      eq(antinukeQuarantineRoles.userId, userId),
      eq(antinukeQuarantineRoles.status, 'pending'),
      eq(antinukeQuarantineRoles.createdAt, now),
    );
    for (const { roleId, status } of previous) {
      if (newRoles.delete(roleId)) {
        tx.update(antinukeQuarantineRoles)
          .set({ status })
          .where(and(current, eq(antinukeQuarantineRoles.roleId, roleId)))
          .run();
      }
    }
    if (newRoles.size) {
      tx.delete(antinukeQuarantineRoles)
        .where(and(current, inArray(antinukeQuarantineRoles.roleId, [...newRoles])))
        .run();
    }
  });
}

export function setQuarantineRoleStatus(
  db: DbOrTx,
  key: { guildId: string; userId: string; roleId: string },
  status: Exclude<AntinukeRoleStatus, 'pending'>,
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
