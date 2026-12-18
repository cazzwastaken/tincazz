import { Events, Listener } from '@sapphire/framework';
import type {
  GuildTextBasedChannel,
  Message,
  PartialMessage,
  ReadonlyCollection,
  Snowflake,
} from 'discord.js';
import { ticketPanels } from '../features/tickets/index.js';

/** Posts the ticket panels a purge removed again. */
export class TicketPanelBulkDeleteListener extends Listener {
  public constructor(context: Listener.LoaderContext) {
    super(context, { name: 'TicketPanelBulkDelete', event: Events.MessageBulkDelete });
  }

  public override run(
    messages: ReadonlyCollection<Snowflake, Message<true> | PartialMessage<true>>,
    channel: GuildTextBasedChannel,
  ) {
    void ticketPanels.onBulkDeleted(channel.guildId, messages.keys()).catch((error: unknown) => {
      this.container.logger.error(
        `ticket panel bulk delete handling failed in ${channel.id}`,
        error,
      );
    });
  }
}
