import {
  ChannelType,
  type Guild,
  type GuildMember,
  PermissionFlagsBits,
  type PermissionsBitField,
  type Role,
} from 'discord.js';
import type { DbOrTx } from '../../db/index.js';
import { isAppealsChannel } from '../appeals/store.js';
import { gateChannelTaken, isGateChannel } from '../gate/store.js';
import { hallSettings } from '../halloffame/store.js';
import { honeypot } from '../honeypot/store.js';
import { logKinds } from '../logs/config.js';
import { staffText } from '../moderation/staff-text.js';
import { rolePanelChannelTaken } from '../role-panels/store.js';
import { logChannelId } from '../settings/store.js';
import {
  manageChannels,
  panelPermissions,
  threadPermissions,
  ticketAccess,
  transcriptPermissions,
} from './config.js';
import {
  isTicketPanelChannel,
  ticketCategoryList,
  ticketPanelList,
  ticketSettings,
  ticketStaffRoleIds,
} from './store.js';

type Permissions = Readonly<PermissionsBitField> | null | undefined;

export interface TicketChannelLike {
  id: string;
  type: ChannelType;
  permissionsFor(subject: GuildMember | Role): Readonly<PermissionsBitField> | null;
}

/** `A`, `A and B`, `A, B and C`. */
function listed(names: readonly string[]): string {
  return names.length < 2
    ? (names[0] ?? '')
    : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

const missing = (needs: readonly (readonly [bigint, string])[], permissions: Permissions) =>
  needs.filter(([bit]) => !permissions?.has(bit)).map(([, name]) => name);

/**
 * Why the bot can't keep a panel in this channel, or undefined when it can. With `threads`, the
 * panel also opens thread tickets, which become private threads of this channel.
 */
export function ticketPanelChannelProblem(
  channel: TicketChannelLike,
  me: GuildMember,
  threads: boolean,
): string | undefined {
  if (channel.type !== ChannelType.GuildText) {
    return 'Pick a text channel: ticket threads open inside the panel’s channel.';
  }
  const lacking = missing(
    [...panelPermissions, ...(threads ? threadPermissions : [])],
    channel.permissionsFor(me),
  );
  return lacking.length > 0 ? `I need ${listed(lacking)} in <#${channel.id}>.` : undefined;
}

/** Why another feature's channel can't hold a ticket panel, or undefined. */
export function ticketPanelConflict(
  db: DbOrTx,
  guildId: string,
  channelId: string,
): string | undefined {
  if (logKinds.some((kind) => logChannelId(db, guildId, kind) === channelId)) {
    return `<#${channelId}> is a log channel, so it can't hold a ticket panel.`;
  }
  if (honeypot(db, guildId).channelId === channelId) {
    return `<#${channelId}> is the honeypot, so it can't hold a ticket panel.`;
  }
  if (isGateChannel(db, guildId, channelId)) {
    return gateChannelTaken(channelId, 'a ticket panel channel');
  }
  if (hallSettings(db, guildId).channelId === channelId) {
    return `<#${channelId}> is the Hall of Fame channel, so it can't hold a ticket panel.`;
  }
  if (isAppealsChannel(db, guildId, channelId)) {
    return `<#${channelId}> is used for ban appeals, so it can't hold a ticket panel.`;
  }
  if (ticketSettings(db, guildId).transcriptChannelId === channelId) {
    return `<#${channelId}> takes ticket transcripts, so it can't hold a ticket panel.`;
  }
  return undefined;
}

/**
 * Why the bot can't open ticket channels in `parent` (a category; undefined: at the top of the
 * channel list), or undefined when it can. Each permission a ticket channel grants must also be
 * the bot's own server-wide: Discord lets a bot grant only what it has.
 */
export function ticketParentProblem(
  parent: TicketChannelLike | undefined,
  me: GuildMember,
): string | undefined {
  if (parent && parent.type !== ChannelType.GuildCategory) {
    return 'Ticket channels open in a category: pick a category, not a channel.';
  }
  const serverWide = missing(ticketAccess, me.permissions);
  if (serverWide.length > 0) {
    return `I need ${listed(serverWide)} server-wide to give ticket channels' members access.`;
  }
  const here = missing(
    [manageChannels, ...ticketAccess],
    parent?.permissionsFor(me) ?? me.permissions,
  );
  if (here.length === 0) return undefined;
  return parent
    ? `I need ${listed(here)} in the <#${parent.id}> category to open ticket channels there.`
    : `I need ${listed(here)} to open ticket channels.`;
}

/**
 * Why a channel can't take transcripts, or undefined. A transcript holds everything said in a
 * ticket, so the channel must be hidden from `@everyone`.
 */
export function ticketTranscriptChannelProblem(
  channel: TicketChannelLike,
  me: GuildMember,
  everyone: Role,
): string | undefined {
  if (channel.type !== ChannelType.GuildText && channel.type !== ChannelType.GuildAnnouncement) {
    return 'Pick a text channel for transcripts.';
  }
  if (channel.permissionsFor(everyone)?.has(PermissionFlagsBits.ViewChannel) !== false) {
    return `Everyone can read <#${channel.id}>: pick a staff-only channel, since transcripts hold everything said in a ticket.`;
  }
  const lacking = missing(transcriptPermissions, channel.permissionsFor(me));
  return lacking.length > 0 ? `I need ${listed(lacking)} in <#${channel.id}>.` : undefined;
}

/** Why another feature's channel can't take transcripts, or undefined. */
export function ticketTranscriptConflict(
  db: DbOrTx,
  guildId: string,
  channelId: string,
): string | undefined {
  if (honeypot(db, guildId).channelId === channelId) {
    return `<#${channelId}> is the honeypot, so it can't take ticket transcripts.`;
  }
  if (isGateChannel(db, guildId, channelId)) {
    return gateChannelTaken(channelId, 'the ticket transcript channel');
  }
  if (isAppealsChannel(db, guildId, channelId)) {
    return `<#${channelId}> is used for ban appeals, so it can't take ticket transcripts.`;
  }
  if (isTicketPanelChannel(db, guildId, channelId)) {
    return `<#${channelId}> holds a ticket panel, so it can't take ticket transcripts.`;
  }
  return rolePanelChannelTaken(db, guildId, channelId, 'the ticket transcript channel');
}

/**
 * Staff roles a new ticket's ping can't reach: Discord only notifies a role the bot may mention,
 * one anyone may mention unless the bot has Mention All Roles where it posts.
 */
export function unmentionableStaffRoles(
  roles: readonly Pick<Role, 'id' | 'mentionable'>[],
  channelPermissions: Permissions,
): string[] {
  if (channelPermissions?.has(PermissionFlagsBits.MentionEveryone)) return [];
  return roles.filter((role) => !role.mentionable).map((role) => role.id);
}

/** Staff of a ticket: a member with one of its type's staff roles, or Manage Server. */
export function isTicketStaff(
  member: { hasRole(id: string): boolean; manageServer: boolean },
  staffRoleIds: readonly string[],
): boolean {
  return member.manageServer || staffRoleIds.some((id) => member.hasRole(id));
}

const fixPanel = ' · `/tickets panel edit`';
const fixCategory = ' · `/tickets category edit`';

/**
 * Everything stopping tickets from working in this server, from the cache: each panel's channel,
 * each ticket type's staff roles and channel category, and the transcript channel. One line each,
 * naming the command that fixes it.
 */
export function ticketPermissionProblems(db: DbOrTx, guild: Guild): string[] {
  const me = guild.members.me;
  if (!me) return [];
  const problems: string[] = [];
  for (const panel of ticketPanelList(db, guild.id)) {
    const name = `Ticket panel **${staffText(panel.title)}**`;
    const categories = ticketCategoryList(db, guild.id, panel.id);
    const channel = guild.channels.cache.get(panel.channelId);
    if (!channel) {
      problems.push(`${name}: I can't find <#${panel.channelId}>${fixPanel}`);
      continue;
    }
    const channelProblem = ticketPanelChannelProblem(
      channel as unknown as TicketChannelLike,
      me,
      categories.some((category) => category.mode === 'thread'),
    );
    if (channelProblem) problems.push(`${name}: ${channelProblem}${fixPanel}`);
    if (categories.length === 0) {
      problems.push(
        `${name} has no ticket types, so nobody can open a ticket from it · \`/tickets category add\``,
      );
    }
    for (const category of categories) {
      const type = `Ticket type **${staffText(category.label)}**`;
      const roleIds = ticketStaffRoleIds(db, guild.id, category.id);
      if (roleIds.length === 0) {
        problems.push(
          `${type} has no staff role, so only Manage Server members can handle it · \`/tickets category role-add\``,
        );
      }
      const parent =
        category.mode === 'channel' && category.parentId
          ? guild.channels.cache.get(category.parentId)
          : undefined;
      if (category.pingStaff) {
        const roles = roleIds.flatMap((id) => guild.roles.cache.get(id) ?? []);
        const where = category.mode === 'thread' ? channel : parent;
        const unmentionable = unmentionableStaffRoles(
          roles,
          where?.permissionsFor(me) ?? me.permissions,
        );
        if (unmentionable.length > 0) {
          problems.push(
            `${type}: I can't ping ${unmentionable.map((id) => `<@&${id}>`).join(', ')}, so new tickets don't notify them. Let anyone mention the role, or turn pings off${fixCategory}`,
          );
        }
      }
      if (category.mode === 'channel') {
        const problem =
          category.parentId && !parent
            ? `I can't find the category <#${category.parentId}> its channels open in.`
            : ticketParentProblem(parent as unknown as TicketChannelLike | undefined, me);
        if (problem) problems.push(`${type}: ${problem}${fixCategory}`);
      }
    }
  }
  const { transcriptChannelId } = ticketSettings(db, guild.id);
  if (transcriptChannelId) {
    const channel = guild.channels.cache.get(transcriptChannelId);
    const problem = channel
      ? ticketTranscriptChannelProblem(
          channel as unknown as TicketChannelLike,
          me,
          guild.roles.everyone,
        )
      : `I can't find <#${transcriptChannelId}>.`;
    if (problem) problems.push(`Ticket transcripts: ${problem} · \`/tickets config transcripts\``);
  }
  return problems;
}
