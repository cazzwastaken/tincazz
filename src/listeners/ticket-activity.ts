import { Events, Listener } from '@sapphire/framework';
import type { Message } from 'discord.js';
import { noteTicketActivity } from '../features/tickets/index.js';

/** A member's message in an open ticket keeps it from auto-closing. */
export class TicketActivityListener extends Listener {
  public constructor(context: Listener.LoaderContext) {
    super(context, { name: 'TicketActivity', event: Events.MessageCreate });
  }

  public override run(message: Message) {
    if (message.author.bot || !message.inGuild()) return;
    try {
      noteTicketActivity(this.container.db, message.channelId, Date.now());
    } catch (error) {
      this.container.logger.error(`ticket activity failed in ${message.channelId}`, error);
    }
  }
}
