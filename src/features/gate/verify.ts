import { container } from '@sapphire/framework';
import type { Guild, GuildMember } from 'discord.js';
import type { DbOrTx } from '../../db/index.js';
import { botFacts, roleFacts } from '../settings/autorole.js';
import { isTooYoung, oldEnoughAt } from './age.js';
import { gateReplies } from './cards.js';
import { gateOverwriteProblem, gateRoleAssignProblem, roleOverwrites } from './checks.js';
import { joinGate } from './store.js';

/**
 * Gives the pressing member the verification role, checking everything again at the press: the
 * gate is on, the member passed screening and has no role yet, the role still exists and is safe
 * to give, and the account is old enough whenever the age check is on (`block` or `kick`). Returns the private
 * reply. Successful verifications are not logged. Never throws.
 */
export async function verifyMember(
  db: DbOrTx,
  guild: Guild,
  member: GuildMember,
  now = Date.now(),
): Promise<string> {
  try {
    const gate = joinGate(db, guild.id);
    if (!gate.channelId || !gate.roleId) return gateReplies.off;
    const { roleId } = gate;
    // Discord's membership screening comes first; members can't get roles before passing it.
    if (member.pending) return gateReplies.screening;
    if (member.roles.cache.has(roleId)) return gateReplies.already;
    const role = guild.roles.cache.get(roleId);
    if (!role) return gateReplies.roleGone;
    // The role can gain moderator permissions (on itself or in a channel overwrite), or move above
    // the bot, after it was set.
    const problem =
      gateRoleAssignProblem(roleFacts(role), botFacts(guild)) ??
      gateOverwriteProblem(roleId, roleOverwrites(guild, roleId));
    if (problem) return gateReplies.cannotGive(problem);
    // Under either age action: with `kick` the join kick may have failed or been skipped (the
    // bot was offline, lacked Kick Members), and the button must not let the account in anyway.
    if (isTooYoung(member.user.createdTimestamp, gate.minAgeDays, now)) {
      return gateReplies.tooYoung(oldEnoughAt(member.user.createdTimestamp, gate.minAgeDays));
    }
    try {
      // One ID, not an array: an array would replace the member's roles with cached ones.
      await member.roles.add(roleId, 'Join gate verification');
    } catch {
      return gateReplies.failed;
    }
    return gateReplies.verified;
  } catch (error) {
    container.logger.warn(`Join gate: verification failed in ${guild.id}`, error);
    return gateReplies.failed;
  }
}
