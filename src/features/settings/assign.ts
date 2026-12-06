import { container } from '@sapphire/framework';
import { type Guild, type GuildMember, Routes } from 'discord.js';
import { heldBackRoleIds } from '../antinuke/store.js';
import { gateRoleBlocked } from '../gate/kick.js';
import { isGateRole } from '../gate/store.js';
import { logConfig } from '../logs/send.js';
import { ModerationDispatchRefused, withModerationDispatch } from '../moderation/rest.js';
import { botCannotAssign, botFacts, moderatorPermissionProblem, roleFacts } from './autorole.js';
import { autoRoles } from './store.js';

/** Automatic grants cannot give the Verify role or restore one held by a quarantine. */
export function automaticRoleHeld(member: GuildMember, roleId: string): boolean {
  const guildId = member.guild.id;
  return (
    isGateRole(container.db, guildId, roleId) ||
    heldBackRoleIds(container.db, guildId, member.user.id).has(roleId)
  );
}

function assignmentProblem(guild: Guild, roleId: string): string | undefined {
  const role = guild.roles.cache.get(roleId);
  if (!role) return 'role no longer exists';
  const facts = roleFacts(role);
  return (
    botCannotAssign(facts, botFacts(guild)) ??
    (moderatorPermissionProblem(facts) ? 'role has moderator permissions' : undefined)
  );
}

/** Gives a new (or just-screened) member the configured auto-roles. Never throws. */
export async function assignAutoRoles(member: GuildMember): Promise<boolean> {
  try {
    const guild = member.guild;
    const target = member.user.bot ? 'bot' : 'member';
    const userId = member.user.id;
    const ids = autoRoles(container.db, guild.id, target);

    const failures: { roleId: string; reason: string }[] = [];
    let wroteRole = false;
    for (const roleId of ids) {
      if (gateRoleBlocked(member)) return false;
      if (
        (wroteRole && !autoRoles(container.db, guild.id, target).includes(roleId)) ||
        automaticRoleHeld(member, roleId)
      ) {
        continue;
      }
      const reason = assignmentProblem(guild, roleId);
      if (reason) {
        failures.push({ roleId, reason });
        continue;
      }
      // An array replaces the member's full role list and can undo concurrent always-role adds.
      try {
        wroteRole = true;
        const route = Routes.guildMemberRole(guild.id, userId, roleId);
        await withModerationDispatch(
          {
            allow: (url, method) =>
              method === 'PUT' &&
              url.endsWith(route) &&
              !gateRoleBlocked(member) &&
              autoRoles(container.db, guild.id, target).includes(roleId) &&
              !automaticRoleHeld(member, roleId) &&
              !assignmentProblem(guild, roleId),
          },
          () => member.roles.add(roleId, 'auto-role'),
        );
      } catch (error) {
        if (error instanceof ModerationDispatchRefused) {
          if (gateRoleBlocked(member)) return false;
          if (
            !autoRoles(container.db, guild.id, target).includes(roleId) ||
            automaticRoleHeld(member, roleId)
          ) {
            continue;
          }
        }
        failures.push({
          roleId,
          reason:
            assignmentProblem(guild, roleId) ??
            (error instanceof Error ? error.message : String(error)),
        });
      }
    }

    if (failures.length > 0) {
      container.logger.warn(
        `Could not assign ${failures.length} auto-role(s) to ${member.user.id} in ${guild.id}`,
      );
      void logConfig(guild.id, { type: 'autorole_failed', userId: member.user.id, failures });
    }
    return failures.length === 0;
  } catch (error) {
    container.logger.error(`auto-role assignment failed for ${member.user.id}`, error);
    return false;
  }
}
