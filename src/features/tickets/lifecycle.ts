import { container } from '@sapphire/framework';
import { DiscordAPIError, type Guild, RESTJSONErrorCodes } from 'discord.js';
import type { Db } from '../../db/index.js';
import { logConfig } from '../logs/send.js';
import { staffText } from '../moderation/staff-text.js';
import { trackOpenTickets, untrackTicket } from './activity.js';
import { closeTicket } from './close.js';
import { ticketPanels } from './panel.js';
import {
  abandonOpeningTickets,
  clearTicketParentEverywhere,
  clearTicketTranscriptsEverywhere,
  closeTicketsInChannel,
  deleteTicketPanelsIn,
  getTicketCategory,
  openThreadTicketsOfPanelsIn,
  openTicketsOf,
  removeTicketStaffRoleEverywhere,
  type Ticket,
  type TicketCategory,
} from './store.js';

const deletedReason = 'Its thread or channel was deleted';

const typeNames = (categories: readonly Pick<TicketCategory, 'label'>[]) =>
  categories.map(({ label }) => `**${staffText(label)}**`).join(', ');

/** Groups rows by their server. */
function byGuild<T extends { guildId: string }>(rows: readonly T[]): Map<string, T[]> {
  const grouped = new Map<string, T[]>();
  for (const row of rows) grouped.set(row.guildId, [...(grouped.get(row.guildId) ?? []), row]);
  return grouped;
}

/** Whether Discord says the channel no longer exists (not merely that the bot can't see it). */
async function channelGone(channelId: string): Promise<boolean> {
  try {
    await container.client.channels.fetch(channelId);
    return false;
  } catch (error) {
    if (error instanceof DiscordAPIError && error.code === RESTJSONErrorCodes.UnknownChannel) {
      return true;
    }
    throw error;
  }
}

/**
 * Closes the tickets of these threads that Discord no longer has, with no transcript. Deleting a
 * channel deletes its threads without a thread delete event for each, so a deleted panel channel's
 * thread tickets are checked one by one: one opened before the panel moved there is elsewhere and
 * stays open (the cache already dropped the deleted channel's threads, so a cached one is found).
 */
async function closeGoneThreads(db: Db, candidates: readonly Ticket[], now: number) {
  for (const ticket of candidates) {
    if (!ticket.channelId) continue;
    try {
      if (await channelGone(ticket.channelId)) {
        closeTicketsInChannel(db, ticket.channelId, deletedReason, now);
        untrackTicket(ticket.channelId);
      }
    } catch (error) {
      container.logger.warn(
        `Tickets: could not check the thread of ticket #${ticket.id} in guild ${ticket.guildId}`,
        error,
      );
    }
  }
}

/**
 * A channel, category or thread was deleted: a panel in it goes with its ticket types (and its
 * ticket threads with the channel), transcripts stop if they went there, ticket types that opened
 * channels in it open them at the top, and a ticket it was closes, with no transcript (the bot's
 * own delete of a closed ticket's channel finds nothing left to close). Each setting change is
 * logged.
 */
export function ticketChannelDeleted(db: Db, channelId: string, now: number): void {
  const { panels, threads, transcripts, parents } = db.transaction((tx) => {
    closeTicketsInChannel(tx, channelId, deletedReason, now);
    // Read before the panels go: their ticket types lead to the tickets.
    const threads = openThreadTicketsOfPanelsIn(tx, channelId);
    return {
      panels: deleteTicketPanelsIn(tx, channelId),
      threads,
      transcripts: clearTicketTranscriptsEverywhere(tx, channelId, now),
      parents: clearTicketParentEverywhere(tx, channelId, now),
    };
  });
  untrackTicket(channelId);
  if (threads.length > 0) void closeGoneThreads(db, threads, now);
  for (const panel of panels) {
    void logConfig(panel.guildId, {
      type: 'setting_auto_cleared',
      setting: 'ticket_panel',
      id: channelId,
      detail: `The ticket panel **${staffText(panel.title)}** was deleted with its channel, with its ticket types. Ticket threads in that channel went with it, so their tickets close; ticket channels stay open. Make a new panel with \`/tickets panel create\`.`,
    });
  }
  for (const guildId of transcripts) {
    void logConfig(guildId, {
      type: 'setting_auto_cleared',
      setting: 'ticket_transcripts',
      id: channelId,
      detail:
        'Closed tickets leave no transcript until you pick a channel with `/tickets config transcripts`.',
    });
  }
  for (const [guildId, categories] of byGuild(parents)) {
    void logConfig(guildId, {
      type: 'setting_auto_cleared',
      setting: 'ticket_parent',
      id: channelId,
      detail: `New ${typeNames(categories)} ticket channels open at the top of the channel list until you pick a category with \`/tickets category edit\`.`,
    });
  }
}

/** A deleted role is no longer staff of any ticket type; logged once with the types it staffed. */
export function ticketRoleDeleted(db: Db, guildId: string, roleId: string): void {
  const categories = removeTicketStaffRoleEverywhere(db, guildId, roleId).flatMap(
    (categoryId) => getTicketCategory(db, guildId, categoryId) ?? [],
  );
  if (categories.length === 0) return;
  void logConfig(guildId, {
    type: 'setting_auto_cleared',
    setting: 'ticket_staff_role',
    id: roleId,
    detail: `The role was deleted, so it is no longer staff of ${typeNames(categories)} tickets. A ticket type with no staff role left is handled by Manage Server members only.`,
  });
}

/** Closes the open tickets of a member who left, with their transcripts. Never throws. */
export async function ticketOpenerLeft(db: Db, guild: Guild, userId: string): Promise<void> {
  try {
    for (const ticket of openTicketsOf(db, guild.id, userId)) {
      await closeTicket(
        db,
        guild,
        ticket,
        { closedBy: null, reason: 'The member left the server' },
        Date.now(),
      );
    }
  } catch (error) {
    container.logger.warn(
      `Tickets: could not close the tickets of ${userId} in ${guild.id}`,
      error,
    );
  }
}

/**
 * At startup: drops opens a restart cut off, tracks the open tickets' activity again and checks
 * every panel is still posted (re-posting the deleted ones).
 */
export async function startTickets(db: Db): Promise<void> {
  try {
    abandonOpeningTickets(db);
    trackOpenTickets(db);
  } catch (error) {
    container.logger.error('Tickets: could not restore open tickets', error);
  }
  await ticketPanels.ensureAll();
}
