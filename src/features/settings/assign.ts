import { container } from '@sapphire/framework';
import type { GuildMember } from 'discord.js';
import { heldBackRoleIds } from '../antinuke/store.js';
import { gateRoleBlocked } from '../gate/kick.js';
import { logConfig } from '../logs/send.js';
import { botCannotAssign, botFacts, moderatorPermissionProblem, roleFacts } from './autorole.js';
import { autoRoles } from './store.js';

/** Gives a new (or just-screened) member the configured auto-roles. Never throws. */
export async function assignAutoRoles(member: GuildMember): Promise<boolean> {
  try {
    const guild = member.guild;
    const ids = autoRoles(container.db, guild.id, member.user.bot ? 'bot' : 'member');
    if (ids.length === 0) return true;
    // A member anti-nuke quarantined who rejoins doesn't get those roles back on join.
    const heldBack = heldBackRoleIds(container.db, guild.id, member.user.id);

    const failures: { roleId: string; reason: string }[] = [];
    for (const roleId of ids) {
      if (heldBack.has(roleId)) continue;
      const role = guild.roles.cache.get(roleId);
      if (!role) {
        failures.push({ roleId, reason: 'role no longer exists' });
        continue;
      }
      const facts = roleFacts(role);
      const reason = botCannotAssign(facts, botFacts(guild));
      if (reason) {
        failures.push({ roleId, reason });
        continue;
      }
      if (moderatorPermissionProblem(facts)) {
        failures.push({ roleId, reason: 'role has moderator permissions' });
        continue;
      }
      if (gateRoleBlocked(member)) return false;
      // An array replaces the member's full role list and can undo concurrent always-role adds.
      try {
        await member.roles.add(roleId, 'auto-role');
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        failures.push({ roleId, reason });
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
