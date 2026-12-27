import type { Guild } from 'discord.js';
import type { DbOrTx } from '../../db/index.js';
import { isAppealsChannel } from '../appeals/store.js';
import {
  type GateChannelLike,
  gateChannelProblem,
  gateOverwriteProblem,
  gateRoleAssignProblem,
  gateRoleTaken,
  roleOverwrites,
} from '../gate/checks.js';
import { gateChannelTaken, isGateChannel } from '../gate/store.js';
import { giveawaySettings } from '../giveaways/settings.js';
import { hallSettings } from '../halloffame/store.js';
import { honeypot } from '../honeypot/store.js';
import { logKinds } from '../logs/config.js';
import { assignProblem } from '../roles/checks.js';
import { alwaysRoleIds } from '../roles/store.js';
import { botFacts, roleFacts } from '../settings/autorole.js';
import { autoRoles, jackpotRoleId, logChannelId } from '../settings/store.js';
import { boughtForGood, shopRoleTaken } from '../shop/role-store.js';
import { isTicketStaffRole, ticketSettings } from '../tickets/store.js';
import { type RolePanel, type RolePanelRole, rolePanelRoleList } from './store.js';

const as = 'on a role panel';

/**
 * Why a panel can't offer this role because another feature uses it, or undefined. Each of these
 * features refuses a panel's role in turn (`rolePanelRoleTaken`).
 */
function rolePanelRoleConflict(db: DbOrTx, guildId: string, roleId: string): string | undefined {
  const taken = (what: string, why: string) =>
    `<@&${roleId}> is ${what}, so it can't be ${as}: ${why}.`;
  const gate = gateRoleTaken(db, guildId, roleId, as);
  if (gate) return gate;
  if (alwaysRoleIds(db, guildId).includes(roleId)) {
    return taken('an always-role', 'everyone has it, and gets it back when it is removed');
  }
  if ((['member', 'bot'] as const).some((t) => autoRoles(db, guildId, t).includes(roleId))) {
    return taken('an auto-role', 'everyone gets it on join');
  }
  if (jackpotRoleId(db, guildId) === roleId) {
    return taken('the gamba jackpot role', 'members would get it without winning');
  }
  if (isTicketStaffRole(db, guildId, roleId)) {
    return taken('a ticket staff role', 'members could let themselves into tickets');
  }
  if (giveawaySettings(db, guildId).managerRoleId === roleId) {
    return taken('the giveaway manager role', 'members could let themselves run giveaways');
  }
  return shopRoleTaken(db, guildId, roleId, as);
}

const roleGone = "That role isn't in this server anymore.";

/**
 * Why a panel can't give this role to a member, or undefined when it can: the rules of the join
 * gate's role (anyone can press the button), then the other features. Asked when the role is added
 * and again at every press, from the cache the gateway keeps current.
 */
export function rolePanelGiveProblem(db: DbOrTx, guild: Guild, roleId: string): string | undefined {
  const role = guild.roles.cache.get(roleId);
  if (!role) return roleGone;
  return (
    gateRoleAssignProblem(roleFacts(role), botFacts(guild), as) ??
    gateOverwriteProblem(roleId, roleOverwrites(guild.channels.cache.values(), roleId), as) ??
    rolePanelRoleConflict(db, guild.id, roleId)
  );
}

/**
 * Why a panel can't take this role off a member, or undefined when it can. A role that became
 * dangerous may be given up; one another feature gives everyone, lets members in with or sold them
 * may not, and what they bought for good stays theirs after the shop stops selling it.
 */
export function rolePanelTakeProblem(
  db: DbOrTx,
  guild: Guild,
  userId: string,
  roleId: string,
): string | undefined {
  const role = guild.roles.cache.get(roleId);
  if (!role) return roleGone;
  return (
    assignProblem(roleFacts(role), botFacts(guild)) ??
    gateRoleTaken(db, guild.id, roleId, as) ??
    shopRoleTaken(db, guild.id, roleId, as) ??
    (boughtForGood(db, { guildId: guild.id, userId }, roleId)
      ? `you bought <@&${roleId}> for good in the role shop, so a panel doesn't take it away.`
      : undefined) ??
    (alwaysRoleIds(db, guild.id).includes(roleId)
      ? `<@&${roleId}> is an always-role, so it would come right back.`
      : undefined)
  );
}

/** Why the bot can't keep a panel in `channel`, or undefined: another feature's, or permissions. */
export function rolePanelChannelProblem(
  db: DbOrTx,
  guild: Guild,
  channel: GateChannelLike,
): string | undefined {
  const { id } = channel;
  const no = (what: string) => `<#${id}> ${what}, so it can't hold a role panel.`;
  if (logKinds.some((kind) => logChannelId(db, guild.id, kind) === id)) {
    return no('is a log channel');
  }
  if (honeypot(db, guild.id).channelId === id) return no('is the honeypot');
  if (isGateChannel(db, guild.id, id)) return gateChannelTaken(id, 'a role panel channel');
  if (hallSettings(db, guild.id).channelId === id) return no('is the Hall of Fame channel');
  if (isAppealsChannel(db, guild.id, id)) return no('is used for ban appeals');
  if (ticketSettings(db, guild.id).transcriptChannelId === id)
    return no('takes ticket transcripts');
  const me = guild.members.me;
  if (!me) return "I couldn't read my own permissions here. Try again.";
  return gateChannelProblem(channel, me);
}

/** What stops a panel from being posted, or undefined. */
export function rolePanelPostProblem(guild: Guild, panel: RolePanel): string | undefined {
  const me = guild.members.me;
  const channel = guild.channels.cache.get(panel.channelId);
  if (!channel) return 'its channel no longer exists.';
  const problem = me ? gateChannelProblem(channel as unknown as GateChannelLike, me) : undefined;
  if (problem) return problem;
  return panel.messageId ? undefined : "it isn't posted: `/rolepanels panel edit` posts it again.";
}

/** Each role of the panel that a press can't give right now, with why. */
export function brokenPanelRoles(
  db: DbOrTx,
  guild: Guild,
  panel: Pick<RolePanel, 'id'>,
): { role: RolePanelRole; problem: string }[] {
  return rolePanelRoleList(db, guild.id, panel.id).flatMap((role) => {
    const problem = rolePanelGiveProblem(db, guild, role.roleId);
    return problem ? [{ role, problem }] : [];
  });
}
