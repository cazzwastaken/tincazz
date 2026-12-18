import { container } from '@sapphire/framework';
import { ChannelType, type Guild, type TextChannel, type ThreadChannel } from 'discord.js';
import type { DbOrTx } from '../../db/index.js';
import { type HeaderFacts, ticketHeaderCard } from './cards.js';
import { getTicketCategory, type Ticket, ticketAnswers, ticketStaffRoleIds } from './store.js';

/** A ticket's thread or channel, or undefined when it is gone or unreadable. */
export async function ticketPlace(
  guild: Guild,
  channelId: string,
): Promise<ThreadChannel | TextChannel | undefined> {
  try {
    const channel = await guild.channels.fetch(channelId);
    if (channel?.isThread() || channel?.type === ChannelType.GuildText) return channel;
  } catch {
    // Unknown Channel, or no access: there is nothing to read or retire.
  }
  return undefined;
}

/** What a ticket's first message shows, from its row and its type (which may be gone). */
export function headerFacts(db: DbOrTx, ticket: Ticket): HeaderFacts {
  const category = getTicketCategory(db, ticket.guildId, ticket.categoryId);
  return {
    ticket,
    label: category?.label ?? 'Ticket',
    welcome: category?.welcome ?? null,
    staffRoleIds: category ? ticketStaffRoleIds(db, ticket.guildId, category.id) : [],
    answers: ticketAnswers(ticket),
  };
}

/** Shows a ticket's claim or close on its first message; failures are logged, never thrown. */
export async function refreshTicketHeader(
  db: DbOrTx,
  guild: Guild,
  ticket: Ticket,
  place?: ThreadChannel | TextChannel,
): Promise<void> {
  if (!ticket.channelId || !ticket.headerMessageId) return;
  const channel = place ?? (await ticketPlace(guild, ticket.channelId));
  if (!channel) return;
  try {
    await channel.messages.edit(ticket.headerMessageId, {
      components: [ticketHeaderCard(headerFacts(db, ticket))],
    });
  } catch (error) {
    container.logger.warn(
      `Tickets: could not update ticket #${ticket.id} in guild ${guild.id}`,
      error,
    );
  }
}
