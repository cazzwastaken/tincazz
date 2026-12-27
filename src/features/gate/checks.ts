import {
  ChannelType,
  type GuildBasedChannel,
  type GuildMember,
  OverwriteType,
  PermissionsBitField,
} from 'discord.js';
import type { DbOrTx } from '../../db/index.js';
import { isAppealsChannel } from '../appeals/store.js';
import { hallSettings } from '../halloffame/store.js';
import { honeypot } from '../honeypot/store.js';
import { logKinds } from '../logs/config.js';
import { rolePanelChannelTaken, rolePanelRoleTaken } from '../role-panels/store.js';
import { alwaysRoleIds } from '../roles/store.js';
import {
  type BotFacts,
  botCannotAssign,
  type InvokerFacts,
  type RoleFacts,
} from '../settings/autorole.js';
import { autoRoles, jackpotRoleId, logChannelId } from '../settings/store.js';
import { shopRoleTaken } from '../shop/role-store.js';
import { ticketChannelTaken } from '../tickets/store.js';
import {
  gateChannelPermissions,
  gateOverwriteNames,
  gateRoleForbiddenPermissions,
} from './config.js';
import { joinGate } from './store.js';

const verificationRole = 'the verification role';

/**
 * Why the bot can't give this role to anyone who presses a public button, or undefined when it can.
 * `as` is what the role would be: the Verify button's role, or one on a role panel.
 */
export function gateRoleAssignProblem(
  role: RoleFacts,
  bot: BotFacts,
  as = verificationRole,
): string | undefined {
  if (role.id === role.guildId) return `\`@everyone\` can't be ${as}.`;
  const problem = botCannotAssign(role, bot);
  if (problem) return problem;
  if ((role.permissions & gateRoleForbiddenPermissions) !== 0n) {
    return `That role has moderator permissions, so it can't be ${as}.`;
  }
  return undefined;
}

/** A channel's permission overwrite for one role: what it allows. */
export interface RoleOverwriteFacts {
  channelId: string;
  allow: bigint;
}

/** Every channel overwrite of the server for this role (threads have none of their own). */
export function roleOverwrites(
  channels: Iterable<GuildBasedChannel | null>,
  roleId: string,
): RoleOverwriteFacts[] {
  const found: RoleOverwriteFacts[] = [];
  for (const channel of channels) {
    if (!channel || !('permissionOverwrites' in channel)) continue;
    const overwrite = channel.permissionOverwrites.cache.get(roleId);
    if (overwrite?.type === OverwriteType.Role) {
      found.push({ channelId: channel.id, allow: overwrite.allow.bitfield });
    }
  }
  return found;
}

/**
 * Why channel overwrites make this role unsafe to hand out at a public button (they allow it a
 * moderator permission somewhere), or undefined when none do.
 */
export function gateOverwriteProblem(
  roleId: string,
  overwrites: readonly RoleOverwriteFacts[],
  as = verificationRole,
): string | undefined {
  const risky = overwrites.filter(({ allow }) => (allow & gateRoleForbiddenPermissions) !== 0n);
  if (risky.length === 0) return undefined;
  const bits = risky.reduce((all, { allow }) => all | (allow & gateRoleForbiddenPermissions), 0n);
  const names = new PermissionsBitField(bits)
    .toArray()
    // The old name of Manage Expressions shares its bit: name it once.
    .filter((name) => name !== 'ManageEmojisAndStickers')
    .map((name) => name.replace(/([a-z])([A-Z])/g, '$1 $2'));
  const shown = risky.slice(0, gateOverwriteNames).map(({ channelId }) => `<#${channelId}>`);
  const more = risky.length - shown.length;
  return `Channel overwrites give <@&${roleId}> moderator permissions (${names.join(', ')}) in ${shown.join(', ')}${more > 0 ? ` and ${more} more` : ''}, so it can't be ${as}. Remove those permissions from the overwrites first.`;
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
  return (
    rolePanelRoleTaken(db, guildId, id, verificationRole) ??
    shopRoleTaken(db, guildId, id, verificationRole)
  );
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

/** Why this channel can't hold the panel, or undefined if no other feature conflicts. */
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
  if (isAppealsChannel(db, guildId, channelId)) {
    return `<#${channelId}> is used for ban appeals, so it can't hold the verification panel.`;
  }
  return (
    ticketChannelTaken(db, guildId, channelId, 'the verification channel') ??
    rolePanelChannelTaken(db, guildId, channelId, 'the verification channel')
  );
}
