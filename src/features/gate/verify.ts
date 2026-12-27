import { container } from '@sapphire/framework';
import {
  type Guild,
  type GuildMember,
  PermissionFlagsBits,
  PermissionsBitField,
  type Role,
} from 'discord.js';
import type { DbOrTx } from '../../db/index.js';
import { type BotFacts, roleFacts } from '../settings/autorole.js';
import { isTooYoung, oldEnoughAt } from './age.js';
import { gateReplies } from './cards.js';
import { gateOverwriteProblem, gateRoleAssignProblem, roleOverwrites } from './checks.js';
import { type JoinGate, joinGate } from './store.js';

/** The bot's role position and permissions, from fetched roles rather than the cache. */
export function freshBotFacts(bot: GuildMember, roles: ReadonlyMap<string, Role>): BotFacts {
  let highest = -1;
  let permissions = 0n;
  for (const id of bot.roles.cache.keys()) {
    const role = roles.get(id);
    if (!role) continue;
    highest = Math.max(highest, role.position);
    permissions |= role.permissions.bitfield;
  }
  return {
    highest,
    canManageRoles: new PermissionsBitField(permissions).has(PermissionFlagsBits.ManageRoles),
  };
}

/**
 * Gives the pressing member the verification role, checking everything again at the press: the
 * gate is on, the member passed screening and has no role yet, the role still exists and is safe
 * to give, and the account is old enough whenever the age check is on (`block` or `kick`). Returns the private
 * reply. Successful verifications are not logged. Never throws.
 */
export async function verifyMember(
  db: DbOrTx,
  guild: Guild,
  press: { userId: string; channelId: string; messageId: string },
  now?: number,
): Promise<string> {
  try {
    const matches = (gate: JoinGate) =>
      gate.channelId === press.channelId && gate.messageId === press.messageId;
    const before = joinGate(db, guild.id);
    if (!before.channelId || !before.roleId) return gateReplies.off;
    if (!matches(before)) return gateReplies.oldPanel;
    const [roles, channels, bot, member] = await Promise.all([
      guild.roles.fetch(),
      guild.channels.fetch(),
      guild.members.fetchMe({ force: true }),
      guild.members.fetch({ user: press.userId, force: true }).catch(() => undefined),
    ]);
    const gate = joinGate(db, guild.id);
    if (!gate.channelId || !gate.roleId) return gateReplies.off;
    if (!matches(gate) || gate.roleId !== before.roleId) return gateReplies.oldPanel;
    if (!member) return gateReplies.noMember;
    const { roleId } = gate;
    // Discord's membership screening comes first; members can't get roles before passing it.
    if (member.pending) return gateReplies.screening;
    if (member.roles.cache.has(roleId)) return gateReplies.already;
    const role = roles.get(roleId);
    if (!role) return gateReplies.roleGone;
    if (!roles.has(guild.id) || channels.some((channel) => channel === null)) {
      return gateReplies.failed;
    }
    // The role can gain moderator permissions (on itself or in a channel overwrite), or move above
    // the bot, after it was set.
    const problem =
      gateRoleAssignProblem(roleFacts(role), freshBotFacts(bot, roles)) ??
      gateOverwriteProblem(roleId, roleOverwrites(channels.values(), roleId));
    if (problem) return gateReplies.cannotGive(problem);
    // Under either age action: with `kick` the join kick may have failed or been skipped (the
    // bot was offline, lacked Kick Members), and the button must not let the account in anyway.
    if (isTooYoung(member.user.createdTimestamp, gate.minAgeDays, now ?? Date.now())) {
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
