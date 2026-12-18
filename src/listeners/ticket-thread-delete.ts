import { Listener } from '@sapphire/framework';
import { Events, GatewayDispatchEvents, type GatewayDispatchPayload } from 'discord.js';
import { ticketChannelDeleted } from '../features/tickets/index.js';

/**
 * A deleted thread closes the ticket it was. Raw, so a thread the cache lost after a restart counts
 * too; channels and categories go through the channel delete listener.
 */
export class TicketThreadDeleteListener extends Listener {
  public constructor(context: Listener.LoaderContext) {
    super(context, { event: Events.Raw });
  }

  public override run(packet: GatewayDispatchPayload) {
    if (packet.t !== GatewayDispatchEvents.ThreadDelete) return;
    try {
      ticketChannelDeleted(this.container.db, packet.d.id, Date.now());
    } catch (error) {
      this.container.logger.error(`ticket thread delete handling failed for ${packet.d.id}`, error);
    }
  }
}
