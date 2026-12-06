import { container } from '@sapphire/framework';
import { type Guild, type GuildMember, Routes } from 'discord.js';
import { gateKickPending, gateRoleBlocked } from '../gate/kick.js';
import { logConfig, logMod } from '../logs/send.js';
import { ModerationDispatchRefused, withModerationDispatch } from '../moderation/rest.js';
import { automaticRoleHeld } from '../settings/assign.js';
import { botFacts, moderatorPermissionProblem, roleFacts } from '../settings/autorole.js';
import { assignProblem } from './checks.js';
import { createRestoreGuard } from './guard.js';
import { alwaysRoleIds } from './store.js';

export interface RoleFailure {
  roleId: string;
  reason: string;
}

export interface EnforceResult {
  added: string[];
  failures: RoleFailure[];
}

export interface EnforceOptions {
  /** Roles just taken off the member. Set (even if empty) only by the member update event. */
  removed?: ReadonlySet<string>;
  now?: number;
}

const guard = createRestoreGuard();
/** Failure reasons already logged, by `guild:role`, until the role is added again. */
const reported = new Map<string, Set<string>>();
/** The last queued run per `guild:user`, so two events can't restore the same role twice. */
const queues = new Map<string, Promise<unknown>>();

export function isEligible(member: GuildMember): boolean {
  return !member.user.bot && member.pending === false;
}

/** Grants from always-role settings must never bypass the age gate or return a quarantined role. */
export function alwaysRoleGrantBlocked(member: GuildMember, roleId: string): boolean {
  return gateRoleBlocked(member) || automaticRoleHeld(member, roleId);
}

function assignmentProblem(guild: Guild, roleId: string): string | undefined {
  const role = guild.roles.cache.get(roleId);
  if (!role) return 'role no longer exists';
  const facts = roleFacts(role);
  return (
    assignProblem(facts, botFacts(guild)) ??
    (moderatorPermissionProblem(facts) ? 'role has moderator permissions' : undefined)
  );
}

function reportFailures(member: GuildMember, failures: RoleFailure[]) {
  const guildId = member.guild.id;
  const fresh = failures.filter(({ roleId, reason }) => {
    const key = `${guildId}:${roleId}`;
    const reasons = reported.get(key) ?? new Set<string>();
    if (reasons.has(reason)) return false;
    reported.set(key, reasons.add(reason));
    return true;
  });
  if (fresh.length === 0) return;
  container.logger.warn(
    `Could not assign ${fresh.length} always-role(s) to ${member.user.id} in ${guildId}`,
  );
  void logConfig(guildId, { type: 'alwaysrole_failed', userId: member.user.id, failures: fresh });
}

async function enforce(member: GuildMember, options: EnforceOptions): Promise<EnforceResult> {
  if (!isEligible(member)) return { added: [], failures: [] };
  const guild = member.guild;
  const guildId = guild.id;
  const userId = member.user.id;
  const now = options.now ?? Date.now();
  const failures: RoleFailure[] = [];
  const added: string[] = [];
  const restored: string[] = [];
  const roleIds = alwaysRoleIds(container.db, guildId);
  let wroteRole = false;
  for (const roleId of roleIds) {
    if (member.roles.cache.has(roleId) || alwaysRoleGrantBlocked(member, roleId)) continue;
    // A pending REST request gives staff time to change the settings or role permissions.
    if (wroteRole && !alwaysRoleIds(container.db, guildId).includes(roleId)) continue;
    const reason = assignmentProblem(guild, roleId);
    if (reason) {
      failures.push({ roleId, reason });
      continue;
    }
    const key = `${guildId}:${userId}:${roleId}`;
    const restoring = options.removed?.has(roleId) ?? false;
    if (restoring) {
      const verdict = guard.take(key, now);
      if (verdict === 'tripped') {
        void logConfig(guildId, { type: 'alwaysrole_restore_stopped', userId, roleId });
      }
      if (verdict !== 'ok') continue;
    } else if (options.removed && guard.blocked(key, now)) {
      // An unrelated update must not undo the stop. Joins and the hourly job are not limited.
      continue;
    }
    // One at a time: adding an array replaces all the member's roles with the cached ones plus
    // these, which would undo changes the cache hasn't seen yet.
    try {
      wroteRole = true;
      const route = Routes.guildMemberRole(guildId, userId, roleId);
      await withModerationDispatch(
        {
          allow: (url, method) =>
            method === 'PUT' &&
            url.endsWith(route) &&
            isEligible(member) &&
            !alwaysRoleGrantBlocked(member, roleId) &&
            alwaysRoleIds(container.db, guildId).includes(roleId) &&
            !assignmentProblem(guild, roleId),
        },
        () => member.roles.add(roleId, 'always-role'),
      );
      added.push(roleId);
      if (restoring) restored.push(roleId);
      reported.delete(`${guildId}:${roleId}`);
    } catch (error) {
      if (restoring) guard.refund(key, now);
      if (
        error instanceof ModerationDispatchRefused &&
        (!isEligible(member) ||
          alwaysRoleGrantBlocked(member, roleId) ||
          !alwaysRoleIds(container.db, guildId).includes(roleId))
      ) {
        continue;
      }
      failures.push({
        roleId,
        reason:
          assignmentProblem(guild, roleId) ??
          (error instanceof Error ? error.message : String(error)),
      });
    }
  }

  if (restored.length > 0) {
    void logMod(guildId, { type: 'alwaysrole_restored', userId, roleIds: restored });
  }
  reportFailures(member, failures);
  return { added, failures };
}

/** Gives an eligible member the always-roles they are missing. Never throws. */
export async function enforceAlwaysRoles(
  member: GuildMember,
  options: EnforceOptions = {},
): Promise<EnforceResult> {
  if (gateKickPending(member)) return { added: [], failures: [] };
  const key = `${member.guild.id}:${member.user.id}`;
  const run = (queues.get(key) ?? Promise.resolve())
    .then(() => enforce(member, options))
    .catch((error: unknown): EnforceResult => {
      container.logger.error(`always-role enforcement failed for ${member.user.id}`, error);
      return { added: [], failures: [] };
    });
  queues.set(key, run);
  try {
    return await run;
  } finally {
    if (queues.get(key) === run) queues.delete(key);
  }
}
