import { ChannelType, type GuildMember, type PermissionsBitField } from 'discord.js';
import type { DbOrTx } from '../../db/index.js';
import { hallSettings } from '../halloffame/store.js';
import { honeypot } from '../honeypot/store.js';
import { logKinds } from '../logs/config.js';
import { alwaysRoleIds } from '../roles/store.js';
import {
  type BotFacts,
  botCannotAssign,
  type InvokerFacts,
  type RoleFacts,
} from '../settings/autorole.js';
import { dangerousPermissions } from '../settings/config.js';
import { autoRoles, jackpotRoleId, logChannelId } from '../settings/store.js';
import { gateChannelPermissions } from './config.js';
import { joinGate } from './store.js';

export const gateRoleModerator =
  "That role has moderator permissions, so it can't be the verification role.";

/** Why the bot can't give this role at the Verify button, or undefined when it can. */
export function gateRoleAssignProblem(role: RoleFacts, bot: BotFacts): string | undefined {
  if (role.id === role.guildId) return "`@everyone` can't be the verification role.";
  const problem = botCannotAssign(role, bot);
  if (problem) return problem;
  if ((role.permissions & dangerousPermissions) !== 0n) return gateRoleModerator;
  return undefined;
}

/** Why an admin can't make this role the verification role, or undefined when they can. */
export function gateRoleProblem(
  db: DbOrTx,
  role: RoleFacts,
  bot: BotFacts,
  invoker: InvokerFacts,
): string | undefined {
  const problem = gateRoleAssignProblem(role, bot);
  if (problem) return problem;
  if (!invoker.isOwner && role.position >= invoker.highest) {
    return 'That role is at or above your highest role.';
  }
  const { guildId, id } = role;
  if (autoRoles(db, guildId, 'member').includes(id) || autoRoles(db, guildId, 'bot').includes(id)) {
    return `<@&${id}> is an auto-role, so everyone would get it on join without verifying. Remove it with \`/settings autorole remove\` first.`;
  }
  if (alwaysRoleIds(db, guildId).includes(id)) {
    return `<@&${id}> is an always-role, so every member would get it without verifying. Remove it with \`/settings alwaysrole remove\` first.`;
  }
  if (jackpotRoleId(db, guildId) === id) {
    return `<@&${id}> is the gamba jackpot role. Pick a role used only for verification.`;
  }
  return undefined;
}

/** The refusal for another feature asked to hand out the verification role, or undefined. */
export function gateRoleTaken(db: DbOrTx, guildId: string, roleId: string, as: string) {
  const { roleId: gateRoleId } = joinGate(db, guildId);
  return gateRoleId === roleId
    ? `<@&${roleId}> is the join gate's verification role, so it can't be ${as}: members would get it without verifying.`
    : undefined;
}

export interface GateChannelLike {
  id: string;
  type: ChannelType;
  permissionsFor(me: GuildMember): Readonly<PermissionsBitField> | null;
}

/** Why the bot can't keep the panel posted in this channel, or undefined when it can. */
export function gateChannelProblem(channel: GateChannelLike, me: GuildMember): string | undefined {
  if (channel.type !== ChannelType.GuildText && channel.type !== ChannelType.GuildAnnouncement) {
    return 'Pick a text or announcement channel.';
  }
  const permissions = channel.permissionsFor(me);
  if (!gateChannelPermissions.every(([bit]) => permissions?.has(bit))) {
    return `I need ${gateChannelPermissions.map(([, name]) => name).join(' and ')} in <#${channel.id}>.`;
  }
  return undefined;
}

/** Why this channel can't hold the panel (a log, honeypot or Hall of Fame channel), or undefined. */
export function gateChannelConflict(
  db: DbOrTx,
  guildId: string,
  channelId: string,
): string | undefined {
  if (logKinds.some((kind) => logChannelId(db, guildId, kind) === channelId)) {
    return `<#${channelId}> is a log channel, so it can't hold the verification panel.`;
  }
  if (honeypot(db, guildId).channelId === channelId) {
    return `<#${channelId}> is the honeypot, so it can't hold the verification panel.`;
  }
  if (hallSettings(db, guildId).channelId === channelId) {
    return `<#${channelId}> is the Hall of Fame channel, so it can't hold the verification panel.`;
  }
  return undefined;
}
