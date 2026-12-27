import { container } from '@sapphire/framework';
import {
  ChannelType,
  DiscordAPIError,
  type Guild,
  type GuildBasedChannel,
  OverwriteType,
  PermissionFlagsBits,
  type PermissionsBitField,
  RESTJSONErrorCodes,
  ThreadAutoArchiveDuration,
  type ThreadChannel,
} from 'discord.js';
import type { Db } from '../../db/index.js';
import { plainText } from '../moderation/staff-text.js';
import { cardReply, discordTime } from '../ui/index.js';
import { trackTicket } from './activity.js';
import { openTicketsText, ticketChannelName, ticketHeaderCard } from './cards.js';
import { ticketAccessBits, ticketLimits } from './config.js';
import { ticketAnswerInputId } from './custom-ids.js';
import { closeGoneTickets, deletePlace } from './gone.js';
import {
  abandonOpen,
  activeTicketsOf,
  getTicketCategory,
  getTicketPanel,
  markTicketOpen,
  openCooldownEnd,
  releaseTicket,
  reserveTicket,
  setTicketChannel,
  setTicketHeader,
  type Ticket,
  type TicketAnswer,
  type TicketCategory,
  type TicketPanel,
  type TicketQuestion,
  ticketSettings,
  ticketStaffRoleIds,
} from './store.js';

export const ticketTypeGone =
  'That ticket type is no longer offered here. Pick another one, or ask the staff.';

/** The panel and ticket type a button, menu or form names, or why it can't open a ticket. */
export function openTarget(
  db: Db,
  guildId: string,
  panelId: number,
  categoryId: number,
): { panel: TicketPanel; category: TicketCategory } | string {
  const panel = getTicketPanel(db, guildId, panelId);
  const category = getTicketCategory(db, guildId, categoryId);
  if (!panel || !category || category.panelId !== panel.id) return ticketTypeGone;
  return { panel, category };
}

/** The refusal at a member's open ticket limit, linking their tickets. */
function limitText(found: readonly Ticket[], maxOpen: number): string {
  const which = openTicketsText(found);
  return maxOpen === 1
    ? `You already have an open ticket: ${which}. Close it before opening another.`
    : `You already have ${found.length} open tickets, the most this server allows: ${which}.`;
}

const cooldownText = (until: number) =>
  `You opened a ticket just now. You can open another ${discordTime(until)}.`;

/** Why a member couldn't talk in a thread ticket opened from this channel, or undefined. */
function threadRefusal(
  category: Pick<TicketCategory, 'mode'>,
  permissions: Readonly<PermissionsBitField> | null,
): string | undefined {
  return category.mode === 'thread' && !permissions?.has(PermissionFlagsBits.SendMessagesInThreads)
    ? "You can't send messages in threads here, so you couldn't talk in a ticket thread. Ask the staff."
    : undefined;
}

export interface OpenRefusal {
  reason: string;
  /** At the limit: the tickets that count. One may be deleted, which only Discord can say. */
  full?: readonly Ticket[];
}

/**
 * Why this member can't open a ticket of this type now, checked before a form is shown: no Send
 * Messages in Threads where a thread ticket would open, their open ticket limit, or their opening
 * cooldown. Asks Discord nothing, since a form must be shown within 3 seconds.
 */
export function openRefusal(
  db: Db,
  category: Pick<TicketCategory, 'guildId' | 'mode'>,
  userId: string,
  permissions: Readonly<PermissionsBitField> | null,
  now: number,
): OpenRefusal | undefined {
  const refusal = threadRefusal(category, permissions);
  if (refusal) return { reason: refusal };
  const { maxOpen } = ticketSettings(db, category.guildId);
  const active = activeTicketsOf(db, category.guildId, userId, now);
  if (active.length >= maxOpen) return { reason: limitText(active, maxOpen), full: active };
  const until = openCooldownEnd(db, category.guildId, userId, now);
  return until === undefined ? undefined : { reason: cooldownText(until) };
}

/** The form's answers, in question order, bounded and cleaned for storage. */
export function readTicketAnswers(
  questions: readonly TicketQuestion[],
  value: (inputId: string) => string | null,
): TicketAnswer[] {
  return questions.map((question) => ({
    question: question.label,
    answer: plainText(
      value(ticketAnswerInputId(question.position)) ?? '',
      question.style === 'short' ? ticketLimits.shortAnswerMax : ticketLimits.paragraphAnswerMax,
    ),
  }));
}

export interface OpenRequest {
  guild: Guild;
  user: { id: string; username: string };
  panelId: number;
  categoryId: number;
  /** The opening interaction's ID: a retry finds the ticket it already opened. */
  creationId: string;
  answers: TicketAnswer[];
  /** The opener's permissions in the panel's channel. */
  permissions: Readonly<PermissionsBitField> | null;
}

export type OpenResult = { ok: true; channelId: string } | { ok: false; reason: string };

const openFailed = "I couldn't open your ticket. Try again in a moment, or ask the staff.";

/** What to tell the member when Discord refused to make their ticket. */
function failureText(error: unknown): string {
  const code = error instanceof DiscordAPIError ? error.code : undefined;
  switch (code) {
    case RESTJSONErrorCodes.MissingPermissions:
    case RESTJSONErrorCodes.MissingAccess:
      return "I'm missing permissions to open tickets here. Please tell the staff.";
    case RESTJSONErrorCodes.MaximumNumberOfGuildChannelsReached:
    case RESTJSONErrorCodes.MaximumActiveThreads:
      return 'This server has too many channels or threads for a new ticket right now. Please tell the staff.';
    default:
      return openFailed;
  }
}

/**
 * The staff a new ticket thread adds one by one: the cached members of its staff roles, bots and
 * the opener left out, at most `maxThreadStaff` (members with Manage Threads see every private
 * thread anyway). A role mention can't be relied on to add them: it only adds anyone when the bot
 * may mention the role.
 */
export function threadStaffIds(
  guild: Guild,
  staffRoleIds: readonly string[],
  openerId: string,
): string[] {
  const ids = new Set<string>();
  for (const roleId of staffRoleIds) {
    for (const member of guild.roles.cache.get(roleId)?.members.values() ?? []) {
      if (ids.size >= ticketLimits.maxThreadStaff) return [...ids];
      if (!member.user.bot && member.id !== openerId) ids.add(member.id);
    }
  }
  return [...ids];
}

/** Adds members to a thread a few at a time; one that can't be added is skipped. */
export async function addToThread(thread: ThreadChannel, userIds: readonly string[]) {
  for (let start = 0; start < userIds.length; start += ticketLimits.threadAddBatch) {
    const batch = userIds.slice(start, start + ticketLimits.threadAddBatch);
    const results = await Promise.allSettled(batch.map((id) => thread.members.add(id)));
    const failed = results.filter(({ status }) => status === 'rejected').length;
    if (failed > 0) {
      container.logger.warn(`Tickets: could not add ${failed} members to thread ${thread.id}`);
    }
  }
}

/** Opens the ticket's private thread in the panel's channel. */
async function openThread(guild: Guild, panel: TicketPanel, ticket: Ticket, request: OpenRequest) {
  const parent = guild.channels.cache.get(panel.channelId);
  if (parent?.type !== ChannelType.GuildText) throw new Error('The panel channel is gone');
  const thread = await parent.threads.create({
    name: ticketChannelName(ticket.id, request.user.username),
    type: ChannelType.PrivateThread,
    invitable: false,
    autoArchiveDuration: ThreadAutoArchiveDuration.OneWeek,
    reason: `Ticket #${ticket.id} opened by ${request.user.id}`,
  });
  return thread;
}

/** Opens the ticket's channel, seen only by the opener, the staff roles and the bot. */
async function openChannel(
  guild: Guild,
  category: TicketCategory,
  ticket: Ticket,
  request: OpenRequest,
  staffRoleIds: readonly string[],
) {
  const me = guild.members.me;
  if (!me) throw new Error('Not a member of the server');
  return guild.channels.create({
    name: ticketChannelName(ticket.id, request.user.username),
    type: ChannelType.GuildText,
    ...(category.parentId ? { parent: category.parentId } : {}),
    permissionOverwrites: [
      { id: guild.id, type: OverwriteType.Role, deny: PermissionFlagsBits.ViewChannel },
      { id: request.user.id, type: OverwriteType.Member, allow: ticketAccessBits },
      ...staffRoleIds.map((id) => ({ id, type: OverwriteType.Role, allow: ticketAccessBits })),
      { id: me.id, type: OverwriteType.Member, allow: ticketAccessBits },
    ],
    reason: `Ticket #${ticket.id} opened by ${request.user.id}`,
  });
}

/**
 * Opens a ticket: reserves its number within the member's limit and cooldown, makes its private
 * thread (in the panel's channel) or channel, and posts its first message, which adds the staff to
 * a thread and pings them when the type does. At the limit, tickets whose thread or channel Discord
 * no longer has are closed and the reservation is tried once more. Anything that fails removes what
 * was made, then gives the number back. Asks Discord, so answer or defer the interaction first.
 * Never throws.
 */
export async function openTicket(db: Db, request: OpenRequest, now: number): Promise<OpenResult> {
  const { guild, user } = request;
  const target = openTarget(db, guild.id, request.panelId, request.categoryId);
  if (typeof target === 'string') return { ok: false, reason: target };
  const { panel, category } = target;
  const refusal = threadRefusal(category, request.permissions);
  if (refusal) return { ok: false, reason: refusal };
  const { maxOpen } = ticketSettings(db, guild.id);
  const reserve = () =>
    reserveTicket(
      db,
      {
        guildId: guild.id,
        categoryId: category.id,
        openerId: user.id,
        mode: category.mode,
        creationId: request.creationId,
        answers: request.answers,
      },
      maxOpen,
      now,
    );
  let reservation = reserve();
  if ('full' in reservation && (await closeGoneTickets(db, reservation.full, now))) {
    reservation = reserve();
  }
  if ('full' in reservation) return { ok: false, reason: limitText(reservation.full, maxOpen) };
  if ('waitUntil' in reservation) {
    return { ok: false, reason: cooldownText(reservation.waitUntil) };
  }
  const { ticket } = reservation;
  if (!reservation.created) {
    if (ticket.status === 'open' && ticket.channelId)
      return { ok: true, channelId: ticket.channelId };
    return {
      ok: false,
      reason:
        ticket.status === 'opening'
          ? 'Your ticket is still opening: it will show up in a moment.'
          : 'That ticket is already closed.',
    };
  }
  const staffRoleIds = ticketStaffRoleIds(db, guild.id, category.id).filter((id) =>
    guild.roles.cache.has(id),
  );
  let place: GuildBasedChannel | undefined;
  try {
    place =
      category.mode === 'thread'
        ? await openThread(guild, panel, ticket, request)
        : await openChannel(guild, category, ticket, request, staffRoleIds);
    setTicketChannel(db, guild.id, ticket.id, place.id);
    if (place.isThread()) await place.members.add(user.id);
    if (!place.isSendable()) throw new Error('The ticket channel is not sendable');
    const header = await place.send({
      ...cardReply(
        ticketHeaderCard({
          ticket: { ...ticket, status: 'open' },
          label: category.label,
          welcome: category.welcome,
          staffRoleIds,
          answers: request.answers,
        }),
      ),
      allowedMentions: { users: [user.id], roles: category.pingStaff ? [...staffRoleIds] : [] },
    });
    setTicketHeader(db, guild.id, ticket.id, header.id);
    if (place.isThread()) await addToThread(place, threadStaffIds(guild, staffRoleIds, user.id));
    if (!markTicketOpen(db, guild.id, ticket.id, header.id, Date.now())) {
      throw new Error('The open was abandoned');
    }
    trackTicket(place.id, guild.id, ticket.id);
    return { ok: true, channelId: place.id };
  } catch (error) {
    container.logger.warn(
      `Tickets: could not open ticket #${ticket.id} in guild ${guild.id}`,
      error,
    );
    if (!place || (await deletePlace(place, `Ticket #${ticket.id} could not open`))) {
      releaseTicket(db, guild.id, ticket.id);
    } else {
      abandonOpen(db, guild.id, ticket.id, place.id);
    }
    return { ok: false, reason: failureText(error) };
  }
}
