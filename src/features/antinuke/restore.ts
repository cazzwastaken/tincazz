import { container } from '@sapphire/framework';
import { DiscordAPIError, type Guild, RESTJSONErrorCodes, Routes } from 'discord.js';
import { classifyDiscordError } from '../moderation/discord-errors.js';
import { withModerationDispatch } from '../moderation/rest.js';
import { assignProblem } from '../roles/checks.js';
import { roleFacts } from '../settings/autorole.js';
import { antinukeRestoreReason } from './config.js';
import { nukeTracker } from './detect.js';
import { lockAntinukeRoles } from './role-lock.js';
import { endQuarantine, isQuarantined, quarantineRoles } from './store.js';
import { forgetNukeActor } from './tracker.js';

export interface RestoreResult {
  /** False when the member has left: the quarantine ends, with nothing to give back. */
  inServer: boolean;
  added: string[];
  held: string[];
  /** Roles not given back, and why. */
  skipped: { id: string; why: string }[];
}

/**
 * Ends a quarantine and gives back what it removed (or may have removed): only roles that still
 * exist, that the member no longer holds and that the bot can assign, one request each, never
 * retried. If ownership changes in flight, an authorized staff member can finish it later.
 */
export async function restoreQuarantine(
  guild: Guild,
  userId: string,
): Promise<RestoreResult | 'none' | 'unknown' | 'busy' | 'owner-changed'> {
  const ownerId = guild.ownerId;
  const unlock = lockAntinukeRoles(guild.id, userId, 'restore');
  if (!unlock) return 'busy';
  try {
    const stillOwner = () => guild.ownerId === ownerId;
    if (!stillOwner()) return 'owner-changed';
    const { db } = container;
    if (!isQuarantined(db, guild.id, userId)) return 'none';
    let inServer: boolean;
    try {
      await guild.members.fetch({ user: userId, force: true });
      inServer = guild.members.cache.has(userId);
    } catch (error) {
      if (!(error instanceof DiscordAPIError && error.code === RESTJSONErrorCodes.UnknownMember)) {
        return 'unknown';
      }
      inServer = false;
    }
    if (!stillOwner()) return 'owner-changed';
    const result: RestoreResult = {
      inServer,
      added: [],
      held: [],
      skipped: [],
    };
    for (const { roleId, status } of quarantineRoles(db, guild.id, userId)) {
      if (status === 'pending') {
        result.skipped.push({ id: roleId, why: "the old quarantine didn't record an attempt" });
        continue;
      }
      if (status !== 'attempted' && status !== 'removed' && status !== 'unknown') continue;
      const member = inServer ? guild.members.cache.get(userId) : undefined;
      const role = guild.roles.cache.get(roleId);
      if (!role || !member) {
        result.skipped.push({ id: roleId, why: role ? 'not in the server' : 'role deleted' });
        continue;
      }
      if (member.roles.cache.has(roleId)) {
        result.held.push(roleId);
        continue;
      }
      const grantProblem = () => {
        const current = guild.roles.cache.get(roleId);
        const me = guild.members.me;
        if (!current) return 'role deleted';
        if (!guild.members.cache.has(userId)) return 'not in the server';
        if (!me || !guild.available) return "I couldn't check my permissions in this server";
        return assignProblem(roleFacts(current), {
          highest: me.roles.highest.position,
          canManageRoles: me.permissions.has('ManageRoles'),
        });
      };
      let problem = grantProblem();
      if (problem) {
        result.skipped.push({ id: roleId, why: problem });
        continue;
      }
      const route = Routes.guildMemberRole(guild.id, userId, roleId);
      let ownerChanged = false;
      let held = false;
      try {
        await withModerationDispatch(
          {
            allow(url, method) {
              ownerChanged = !stillOwner();
              if (ownerChanged || method !== 'PUT' || !url.endsWith(route)) return false;
              held = guild.members.cache.get(userId)?.roles.cache.has(roleId) ?? false;
              problem = grantProblem();
              return !held && !problem;
            },
            retryRateLimit: false,
          },
          () =>
            guild.members.addRole({ user: userId, role: roleId, reason: antinukeRestoreReason }),
        );
        result.added.push(roleId);
      } catch (error) {
        if (ownerChanged || !stillOwner()) return 'owner-changed';
        if (held) {
          result.held.push(roleId);
          continue;
        }
        result.skipped.push({
          id: roleId,
          why:
            problem ??
            (classifyDiscordError(error) === 'refused'
              ? 'Discord refused it'
              : "Discord didn't confirm it; check their roles"),
        });
      }
      if (!stillOwner()) return 'owner-changed';
    }
    endQuarantine(db, guild.id, userId);
    forgetNukeActor(nukeTracker(), guild.id, userId);
    return result;
  } finally {
    unlock();
  }
}
