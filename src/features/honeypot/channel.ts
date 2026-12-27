import {
  ChannelType,
  type GuildMember,
  PermissionFlagsBits,
  type PermissionsBitField,
  type Role,
} from 'discord.js';
import type { DbOrTx } from '../../db/index.js';
import { gateChannelTaken, isGateChannel } from '../gate/store.js';
import { hallSettings } from '../halloffame/store.js';
import { logKinds } from '../logs/config.js';
import { rolePanelChannelTaken } from '../role-panels/store.js';
import { gameChannels } from '../settings/game-channels.js';
import { logChannelId } from '../settings/store.js';
import { ticketChannelTaken } from '../tickets/store.js';

export interface HoneypotChannelLike {
  id: string;
  type: ChannelType;
  permissionsFor(me: GuildMember): Readonly<PermissionsBitField> | null;
}

/** Why the bot cannot run the honeypot in this channel, or undefined when it can. */
export function honeypotChannelProblem(
  channel: HoneypotChannelLike,
  me: GuildMember,
): string | undefined {
  if (channel.type !== ChannelType.GuildText && channel.type !== ChannelType.GuildAnnouncement) {
    return 'Pick a text or announcement channel.';
  }
  const permissions = channel.permissionsFor(me);
  if (
    !permissions?.has(PermissionFlagsBits.ViewChannel) ||
    !permissions.has(PermissionFlagsBits.SendMessages) ||
    !permissions.has(PermissionFlagsBits.ManageMessages)
  ) {
    return `I need View Channel, Send Messages and Manage Messages in <#${channel.id}>.`;
  }
  if (!me.permissions.has(PermissionFlagsBits.BanMembers)) {
    return 'I need the Ban Members permission.';
  }
  return undefined;
}

const reachPermissions = [
  ['View Channel', PermissionFlagsBits.ViewChannel],
  ['Send Messages', PermissionFlagsBits.SendMessages],
  ['Attach Files', PermissionFlagsBits.AttachFiles],
] as const;

/**
 * What `@everyone` lacks in the honeypot to post there, by name. A spam account that can't post
 * (or can't attach the image it spams) is never caught. Not a hard problem: a role every member
 * has (such as the join gate's) may give them instead.
 */
export function honeypotReachGaps(
  channel: { permissionsFor(role: Role): Readonly<PermissionsBitField> | null },
  everyone: Role,
): string[] {
  const permissions = channel.permissionsFor(everyone);
  return reachPermissions.filter(([, bit]) => !permissions?.has(bit)).map(([name]) => name);
}

/** Why this channel can't become the honeypot (a log, game or Hall of Fame channel), or undefined. */
export function honeypotConflict(
  db: DbOrTx,
  guildId: string,
  channelId: string,
): string | undefined {
  if (logKinds.some((kind) => logChannelId(db, guildId, kind) === channelId)) {
    return `<#${channelId}> is a log channel, so it can't be the honeypot.`;
  }
  if (gameChannels(db, guildId).includes(channelId)) {
    return `<#${channelId}> is a game channel, so it can't be the honeypot.`;
  }
  if (hallSettings(db, guildId).channelId === channelId) {
    return `<#${channelId}> is the Hall of Fame channel, so it can't be the honeypot.`;
  }
  if (isGateChannel(db, guildId, channelId)) return gateChannelTaken(channelId, 'the honeypot');
  return (
    ticketChannelTaken(db, guildId, channelId, 'the honeypot') ??
    rolePanelChannelTaken(db, guildId, channelId, 'the honeypot')
  );
}
