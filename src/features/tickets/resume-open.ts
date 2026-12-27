import { container } from '@sapphire/framework';
import type { Guild } from 'discord.js';
import type { Db } from '../../db/index.js';
import { trackTicket } from './activity.js';
import { deletePlace, isUnknownChannel } from './gone.js';
import { ticketPlace } from './header.js';
import { addToThread, threadStaffIds } from './open.js';
import {
  getTicket,
  markTicketOpen,
  releaseTicket,
  type Ticket,
  ticketStaffRoleIds,
  unfinishedOpens,
} from './store.js';

/** What {@link resumeOpens} leaves to do with Discord. */
export interface ResumedOpens {
  /** Now open; a thread may still miss some of its people. */
  opened: Ticket[];
  /** Still `opening`: a thread or channel with no first message, to delete. */
  halfMade: Ticket[];
}

/**
 * Settles the opens a restart or a failed delete left `opening`, those reserved up to `before`
 * (all of them without it). One whose first message was posted is open: people may have written in
 * it since. One with no thread or channel gives its number back.
 */
export function resumeOpens(db: Db, now: number, before?: number): ResumedOpens {
  const opened: Ticket[] = [];
  const halfMade: Ticket[] = [];
  for (const ticket of unfinishedOpens(db, before)) {
    const { guildId, id, channelId, headerMessageId } = ticket;
    if (!channelId) releaseTicket(db, guildId, id);
    else if (!headerMessageId) halfMade.push(ticket);
    else if (markTicketOpen(db, guildId, id, headerMessageId, now)) {
      trackTicket(channelId, guildId, id);
      opened.push(ticket);
    }
  }
  return { opened, halfMade };
}

/** Adds a resumed ticket's opener and staff to its thread again: adding someone twice is harmless. */
async function addPeople(db: Db, guild: Guild, ticket: Ticket) {
  if (ticket.mode !== 'thread' || !ticket.channelId) return;
  // Its thread may have turned out to be deleted.
  if (getTicket(db, guild.id, ticket.id)?.status !== 'open') return;
  const place = await ticketPlace(guild, ticket.channelId);
  if (!place?.isThread()) return;
  const roleIds = ticketStaffRoleIds(db, guild.id, ticket.categoryId);
  await addToThread(place, [ticket.openerId, ...threadStaffIds(guild, roleIds, ticket.openerId)]);
}

/**
 * Deletes the thread or channel of an open that never got its first message, then gives its number
 * back. While Discord doesn't confirm the delete the row keeps the number, for the next run.
 */
async function dropHalfMade(db: Db, guild: Guild, ticket: Ticket) {
  if (!ticket.channelId) return;
  let gone: boolean;
  try {
    const place = await guild.channels.fetch(ticket.channelId);
    gone = place !== null && (await deletePlace(place, `Ticket #${ticket.id} could not open`));
  } catch (error) {
    if (!isUnknownChannel(error)) throw error;
    gone = true;
  }
  if (gone) releaseTicket(db, guild.id, ticket.id);
}

/** Does what {@link resumeOpens} left, in the servers the bot is in. Never throws. */
export async function finishResumedOpens(
  db: Db,
  guilds: { get(id: string): Guild | undefined },
  { opened, halfMade }: ResumedOpens,
): Promise<void> {
  for (const [tickets, finish] of [
    [opened, addPeople],
    [halfMade, dropHalfMade],
  ] as const) {
    for (const ticket of tickets) {
      const guild = guilds.get(ticket.guildId);
      if (!guild?.available) continue;
      try {
        await finish(db, guild, ticket);
      } catch (error) {
        container.logger.warn(
          `Tickets: could not settle the unfinished ticket #${ticket.id} in guild ${guild.id}`,
          error,
        );
      }
    }
  }
}
