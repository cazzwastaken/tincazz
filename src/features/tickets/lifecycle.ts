import { container } from '@sapphire/framework';
import type { Guild } from 'discord.js';
import type { Db } from '../../db/index.js';
import { logConfig } from '../logs/send.js';
import { staffText } from '../moderation/staff-text.js';
import { trackOpenTickets, untrackTicket } from './activity.js';
import { closeTicket, resumeTicketCloses } from './close.js';
import { closeGoneTickets, deletedReason } from './gone.js';
import { ticketPanels } from './panel.js';
import { finishResumedOpens, type ResumedOpens, resumeOpens } from './resume-open.js';
import {
  clearTicketParentEverywhere,
  clearTicketTranscriptsEverywhere,
  closeTicketsInChannel,
  deleteTicketPanelsIn,
  getTicketCategory,
  openThreadTickets,
  openTicketChannels,
  openTicketsOf,
  removeTicketStaffRoleEverywhere,
  type TicketCategory,
} from './store.js';

const typeNames = (categories: readonly Pick<TicketCategory, 'label'>[]) =>
  categories.map(({ label }) => `**${staffText(label)}**`).join(', ');

/** Groups rows by their server. */
function byGuild<T extends { guildId: string }>(rows: readonly T[]): Map<string, T[]> {
  const grouped = new Map<string, T[]>();
  for (const row of rows) grouped.set(row.guildId, [...(grouped.get(row.guildId) ?? []), row]);
  return grouped;
}

/**
 * A channel, category or thread was deleted: a panel in it goes with its ticket types,
 * transcripts stop if they went there, ticket types that opened channels in it open them at the
 * top, and a ticket it was closes, with no transcript (the bot's own delete of a closed ticket's
 * channel finds nothing left to close). Each setting change is logged.
 */
export function ticketChannelDeleted(db: Db, channelId: string, now: number): void {
  const { panels, transcripts, parents } = db.transaction((tx) => {
    closeTicketsInChannel(tx, channelId, deletedReason, now);
    return {
      panels: deleteTicketPanelsIn(tx, channelId),
      transcripts: clearTicketTranscriptsEverywhere(tx, channelId, now),
      parents: clearTicketParentEverywhere(tx, channelId, now),
    };
  });
  untrackTicket(channelId);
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

/**
 * A channel that can hold threads was deleted. Discord deletes its threads with it, without a
 * thread delete event for each, and the client drops them from its cache: the server's open thread
 * tickets whose thread is no longer cached are checked with Discord, and those it no longer has
 * close, with no transcript. That covers tickets opened before their panel moved away or was
 * deleted; a thread Discord still has (archived since the bot started) stays open.
 */
export function ticketThreadParentDeleted(db: Db, guildId: string, now: number): void {
  const { cache } = container.client.channels;
  const unseen = openThreadTickets(db, guildId).filter(
    ({ channelId }) => channelId !== null && !cache.has(channelId),
  );
  if (unseen.length > 0) void closeGoneTickets(db, unseen, now);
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
 * At startup: completes or drops the opens a restart cut off (`resume-open.ts`), tracks the open
 * tickets' activity again and checks every panel is still posted (re-posting the deleted ones).
 * Open tickets whose thread or channel was deleted while the bot was offline are closed, with no
 * transcript: only those not in the cache of a server the bot is in are asked about, and only
 * Discord's Unknown Channel closes one. Closes a restart cut off are then finished.
 */
export async function startTickets(db: Db, now = Date.now()): Promise<void> {
  let resumed: ResumedOpens = { opened: [], halfMade: [] };
  try {
    // No open can still be running, so all of them.
    resumed = resumeOpens(db, now);
    trackOpenTickets(db);
  } catch (error) {
    container.logger.error('Tickets: could not restore open tickets', error);
  }
  const { guilds, channels } = container.client;
  const missing = openTicketChannels(db).filter(
    ({ guildId, channelId }) => guilds.cache.has(guildId) && !channels.cache.has(channelId),
  );
  await closeGoneTickets(db, missing, now);
  await finishResumedOpens(db, guilds.cache, resumed);
  await resumeTicketCloses(db, guilds.cache);
  await ticketPanels.ensureAll();
}
