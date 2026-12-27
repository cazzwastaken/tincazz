import { container } from '@sapphire/framework';
import {
  type Guild,
  type GuildMember,
  OverwriteType,
  PermissionFlagsBits,
  type PermissionsBitField,
  type TextChannel,
} from 'discord.js';
import type { DbOrTx } from '../../db/index.js';
import { quarantineRefusal } from '../antinuke/store.js';
import { renameChannel } from '../honeypot/rename.js';
import { plainText, staffText } from '../moderation/staff-text.js';
import { isTicketStaff } from './checks.js';
import { ticketClosing } from './close.js';
import { ticketLimits } from './config.js';
import { refreshTicketHeader, ticketPlace } from './header.js';
import {
  claimTicketRow,
  getTicket,
  getTicketCategory,
  type Ticket,
  ticketInChannel,
  ticketStaffRoleIds,
  unclaimTicketRow,
} from './store.js';

/** Who acts on a ticket. */
export interface TicketActor {
  id: string;
  /** Has one of the ticket type's staff roles, or Manage Server. */
  staff: boolean;
  manageServer: boolean;
  /** The anti-nuke quarantine refusal, when they are quarantined: it refuses their staff powers. */
  quarantined?: string;
}

/** What an interaction says of the member using it: Discord sends their current roles with it. */
export interface ActingMember {
  user: { id: string };
  member: { roles: readonly string[] | { cache: { has(id: string): boolean } } } | null;
  memberPermissions: Readonly<PermissionsBitField> | null;
}

export type TicketAction = 'claim' | 'unclaim' | 'close' | 'add' | 'remove' | 'rename';

/** A done action's note for the ticket (posted for everyone in it), or why it wasn't done. */
export type ActionResult =
  { ok: true; text: string; ping?: string[] } | { ok: false; text: string };

export const notInTicket = 'Use this inside an open ticket.';
export const staffOnly = 'Only the staff of this ticket can do that.';
const refused = (text: string): ActionResult => ({ ok: false, text });
const placeGone = "I can't find this ticket's thread or channel.";

/** The open ticket of the thread or channel `channelId`, if it is one. */
export function openTicketHere(db: DbOrTx, channelId: string | null): Ticket | undefined {
  if (!channelId) return undefined;
  const ticket = ticketInChannel(db, channelId);
  return ticket?.status === 'open' ? ticket : undefined;
}

/** Why `channelId` has no open ticket to act on. */
export function noOpenTicketHere(db: DbOrTx, channelId: string | null): string {
  const status = channelId ? ticketInChannel(db, channelId)?.status : undefined;
  return status === 'closing' ? ticketClosing : notInTicket;
}

/** The member acting on `ticket`, as of this interaction (a cached role can't grant staff). */
export function ticketActor(
  db: DbOrTx,
  ticket: Pick<Ticket, 'guildId' | 'categoryId'>,
  interaction: ActingMember,
): TicketActor {
  const roles = interaction.member?.roles;
  const hasRole = (id: string) =>
    roles === undefined ? false : 'cache' in roles ? roles.cache.has(id) : roles.includes(id);
  const manageServer = interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild) ?? false;
  const category = getTicketCategory(db, ticket.guildId, ticket.categoryId);
  const roleIds = category ? ticketStaffRoleIds(db, ticket.guildId, category.id) : [];
  return {
    id: interaction.user.id,
    staff: isTicketStaff({ hasRole, manageServer }, roleIds),
    manageServer,
    quarantined: quarantineRefusal(db, ticket.guildId, interaction.user.id),
  };
}

/**
 * Why `actor` can't do `action` to the ticket, from what is known before anything is sent: staff
 * act; the member who opened it may also close it; only the claimer or Manage Server unclaims.
 * A member anti-nuke quarantined has no staff powers here either (the same refusal as every other
 * staff entry point), but still closes a ticket they opened: that is no staff power.
 */
export function ticketActionRefusal(
  action: TicketAction,
  ticket: Pick<Ticket, 'openerId' | 'claimedBy'>,
  actor: TicketActor,
): string | undefined {
  const ownClose = action === 'close' && actor.id === ticket.openerId;
  // Whoever has no staff power here gets the usual refusal, quarantined or not.
  const power = actor.staff || actor.manageServer || ticket.claimedBy === actor.id;
  if (actor.quarantined && power && !ownClose) return actor.quarantined;
  return roleRefusal(action, ticket, actor);
}

function roleRefusal(
  action: TicketAction,
  ticket: Pick<Ticket, 'openerId' | 'claimedBy'>,
  actor: TicketActor,
): string | undefined {
  switch (action) {
    case 'close':
      return actor.staff || actor.id === ticket.openerId
        ? undefined
        : 'Only the staff of this ticket or the member who opened it can close it.';
    case 'claim':
      if (!actor.staff) return staffOnly;
      if (ticket.claimedBy === actor.id) return 'You already claimed this ticket.';
      return ticket.claimedBy ? `<@${ticket.claimedBy}> already claimed this ticket.` : undefined;
    case 'unclaim':
      if (!ticket.claimedBy) return 'Nobody has claimed this ticket.';
      return ticket.claimedBy === actor.id || actor.manageServer
        ? undefined
        : `Only <@${ticket.claimedBy}> or a Manage Server member can unclaim it.`;
    default:
      return actor.staff ? undefined : staffOnly;
  }
}

export async function claimTicket(
  db: DbOrTx,
  guild: Guild,
  ticket: Ticket,
  actor: TicketActor,
): Promise<ActionResult> {
  const refusal = ticketActionRefusal('claim', ticket, actor);
  if (refusal) return refused(refusal);
  const claimed = claimTicketRow(db, guild.id, ticket.id, actor.id);
  if (!claimed) {
    const latest = getTicket(db, guild.id, ticket.id);
    if (latest?.status !== 'open') return refused('That ticket is closed.');
    return refused(ticketActionRefusal('claim', latest, actor) ?? 'Try again.');
  }
  await refreshTicketHeader(db, guild, claimed);
  return { ok: true, text: `🙋 <@${actor.id}> claimed this ticket and will handle it.` };
}

export async function unclaimTicket(
  db: DbOrTx,
  guild: Guild,
  ticket: Ticket,
  actor: TicketActor,
): Promise<ActionResult> {
  const refusal = ticketActionRefusal('unclaim', ticket, actor);
  if (refusal || !ticket.claimedBy) return refused(refusal ?? 'Nobody has claimed this ticket.');
  const claimer = ticket.claimedBy;
  const unclaimed = unclaimTicketRow(db, guild.id, ticket.id, claimer);
  if (!unclaimed) return refused('That ticket changed meanwhile: try again.');
  await refreshTicketHeader(db, guild, unclaimed);
  return {
    ok: true,
    text:
      claimer === actor.id
        ? `<@${actor.id}> unclaimed this ticket: any staff member can claim it.`
        : `<@${actor.id}> took this ticket off <@${claimer}>: any staff member can claim it.`,
  };
}

export async function addToTicket(
  guild: Guild,
  ticket: Ticket,
  actor: TicketActor,
  target: GuildMember,
): Promise<ActionResult> {
  const refusal = ticketActionRefusal('add', ticket, actor);
  if (refusal) return refused(refusal);
  const place = ticket.channelId ? await ticketPlace(guild, ticket.channelId) : undefined;
  if (!place) return refused(placeGone);
  try {
    if (place.isThread()) {
      if (!place.parent?.permissionsFor(target)?.has(PermissionFlagsBits.ViewChannel)) {
        return refused(
          `<@${target.id}> can't see <#${place.parentId}>, so they can't see its ticket threads either.`,
        );
      }
      await place.members.add(target.id);
    } else {
      const me = guild.members.me;
      if (!me || !place.permissionsFor(me)?.has(PermissionFlagsBits.ManageRoles)) {
        return refused(`I need Manage Roles in <#${place.id}> to let someone in.`);
      }
      await (place as TextChannel).permissionOverwrites.edit(
        target.id,
        {
          ViewChannel: true,
          SendMessages: true,
          ReadMessageHistory: true,
          AttachFiles: true,
          EmbedLinks: true,
        },
        { reason: `Ticket #${ticket.id}: added by ${actor.id}`, type: OverwriteType.Member },
      );
    }
  } catch (error) {
    container.logger.warn(`Tickets: could not add a member to ticket #${ticket.id}`, error);
    return refused(`I couldn't add <@${target.id}>: check my permissions in <#${place.id}>.`);
  }
  return {
    ok: true,
    text: `<@${actor.id}> added <@${target.id}> to this ticket.`,
    ping: [target.id],
  };
}

/** Why `userId` can't be taken out of the ticket, whoever asks: its opener, or this bot. */
export function ticketRemoveRefusal(
  guild: Guild,
  ticket: Pick<Ticket, 'openerId'>,
  userId: string,
): string | undefined {
  if (userId === ticket.openerId) return 'They opened this ticket: close it instead.';
  return userId === guild.members.me?.id
    ? 'I have to stay in the ticket to save its transcript and close it.'
    : undefined;
}

export async function removeFromTicket(
  db: DbOrTx,
  guild: Guild,
  ticket: Ticket,
  actor: TicketActor,
  target: GuildMember,
): Promise<ActionResult> {
  const refusal =
    ticketActionRefusal('remove', ticket, actor) ?? ticketRemoveRefusal(guild, ticket, target.id);
  if (refusal) return refused(refusal);
  const place = ticket.channelId ? await ticketPlace(guild, ticket.channelId) : undefined;
  if (!place) return refused(placeGone);
  try {
    if (place.isThread()) {
      await place.members.remove(target.id);
    } else {
      const me = guild.members.me;
      if (!me || !place.permissionsFor(me)?.has(PermissionFlagsBits.ManageRoles)) {
        return refused(`I need Manage Roles in <#${place.id}> to take someone out.`);
      }
      await (place as TextChannel).permissionOverwrites.delete(
        target.id,
        `Ticket #${ticket.id}: removed by ${actor.id}`,
      );
    }
  } catch (error) {
    container.logger.warn(`Tickets: could not remove a member from ticket #${ticket.id}`, error);
    return refused(`I couldn't remove <@${target.id}>: check my permissions in <#${place.id}>.`);
  }
  const category = getTicketCategory(db, guild.id, ticket.categoryId);
  const roleIds = category ? ticketStaffRoleIds(db, guild.id, category.id) : [];
  const viaRole =
    !place.isThread() && roleIds.some((id) => target.roles.cache.has(id))
      ? ' They still see it through a staff role.'
      : '';
  return { ok: true, text: `<@${actor.id}> removed <@${target.id}> from this ticket.${viaRole}` };
}

export async function renameTicket(
  guild: Guild,
  ticket: Ticket,
  actor: TicketActor,
  rawName: string,
): Promise<ActionResult> {
  const refusal = ticketActionRefusal('rename', ticket, actor);
  if (refusal) return refused(refusal);
  const name = plainText(rawName, ticketLimits.nameMax).replaceAll('\n', ' ');
  if (!name) return refused('Give the ticket a name.');
  const place = ticket.channelId ? await ticketPlace(guild, ticket.channelId) : undefined;
  if (!place) return refused(placeGone);
  const result = await renameChannel(place, name, `Ticket #${ticket.id}: renamed by ${actor.id}`);
  switch (result.outcome) {
    case 'renamed':
      return {
        ok: true,
        text: `<@${actor.id}> renamed this ticket to **${staffText(result.name)}**.`,
      };
    case 'rate-limited':
      return refused('Discord allows two renames every 10 minutes: try again later.');
    case 'refused':
      return refused(
        `Discord refused the rename: check my Manage Channels or Manage Threads permission in <#${place.id}>.`,
      );
    default:
      return refused("Discord didn't confirm the rename: check the ticket's name in a moment.");
  }
}
