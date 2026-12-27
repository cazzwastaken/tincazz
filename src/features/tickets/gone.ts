import { container } from '@sapphire/framework';
import { DiscordAPIError, type GuildBasedChannel, RESTJSONErrorCodes } from 'discord.js';
import type { Db } from '../../db/index.js';
import { untrackTicket } from './activity.js';
import { closeTicketsInChannel, type Ticket } from './store.js';

export const deletedReason = 'Its thread or channel was deleted';

export const isUnknownChannel = (error: unknown) =>
  error instanceof DiscordAPIError && error.code === RESTJSONErrorCodes.UnknownChannel;

/**
 * Whether Discord says the channel no longer exists (not merely that the bot can't see it). Always
 * asks Discord: after a new gateway session the client still caches channels deleted meanwhile.
 */
async function channelGone(channelId: string): Promise<boolean> {
  try {
    await container.client.channels.fetch(channelId, { force: true });
    return false;
  } catch (error) {
    if (isUnknownChannel(error)) return true;
    throw error;
  }
}

/**
 * Closes the open tickets among these whose thread or channel Discord no longer has, with no
 * transcript; whether any closed. A check that fails leaves its ticket open.
 */
export async function closeGoneTickets(
  db: Db,
  candidates: readonly Pick<Ticket, 'guildId' | 'id' | 'channelId'>[],
  now: number,
): Promise<boolean> {
  let closed = false;
  for (const ticket of candidates) {
    if (!ticket.channelId) continue;
    try {
      if (await channelGone(ticket.channelId)) {
        if (closeTicketsInChannel(db, ticket.channelId, deletedReason, now).length > 0) {
          closed = true;
        }
        untrackTicket(ticket.channelId);
      }
    } catch (error) {
      container.logger.warn(
        `Tickets: could not check the thread of ticket #${ticket.id} in guild ${ticket.guildId}`,
        error,
      );
    }
  }
  return closed;
}

/** Deletes the thread or channel of an open that failed; whether it is gone. Never throws. */
export async function deletePlace(
  place: Pick<GuildBasedChannel, 'id' | 'delete'>,
  reason: string,
): Promise<boolean> {
  try {
    await place.delete(reason);
    return true;
  } catch (error) {
    if (isUnknownChannel(error)) return true;
    container.logger.warn(`Tickets: could not delete the unopened ticket ${place.id}`, error);
    return false;
  }
}
