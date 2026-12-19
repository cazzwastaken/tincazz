import { Events, Listener } from '@sapphire/framework';
import type { Message, PartialMessage } from 'discord.js';
import { ticketPanels } from '../features/tickets/index.js';

/** Posts a ticket panel again when someone deletes it. */
export class TicketPanelDeleteListener extends Listener {
  public constructor(context: Listener.LoaderContext) {
    super(context, { name: 'TicketPanelDelete', event: Events.MessageDelete });
  }

  public override run(message: Message | PartialMessage) {
    // Partials carry only the IDs, which is all the panel check needs.
    void ticketPanels.onDeleted({ id: message.id, guildId: message.guildId }).catch((error) => {
      this.container.logger.error(`ticket panel delete handling failed for ${message.id}`, error);
    });
  }
}
