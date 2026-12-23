import { Listener } from '@sapphire/framework';
import { Events, GatewayDispatchEvents, type GatewayDispatchPayload } from 'discord.js';
import { cancelGiveawayPosts } from '../features/giveaways/index.js';

export class GiveawayEventsListener extends Listener {
  public constructor(context: Listener.LoaderContext) {
    super(context, { event: Events.Raw });
  }

  public override run(packet: GatewayDispatchPayload) {
    // Raw events also cover uncached messages after a restart.
    if (
      packet.t !== GatewayDispatchEvents.MessageDelete &&
      packet.t !== GatewayDispatchEvents.MessageDeleteBulk
    ) {
      return;
    }
    if (!packet.d.guild_id) return;
    cancelGiveawayPosts(
      this.container.db,
      packet.d.guild_id,
      packet.t === GatewayDispatchEvents.MessageDeleteBulk ? packet.d.ids : [packet.d.id],
    );
  }
}
