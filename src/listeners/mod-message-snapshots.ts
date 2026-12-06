import { Listener } from '@sapphire/framework';
import {
  Events,
  GatewayDispatchEvents,
  type GatewayDispatchPayload,
  type GatewayMessageCreateDispatchData,
  type GatewayMessageUpdateDispatchData,
} from 'discord.js';
import { rememberMessageSnapshot } from '../features/moderation/message-snapshots.js';

/** Retains recent text for deletion events Discord.js delivers as uncached partials. */
export class ModMessageSnapshotsListener extends Listener {
  public constructor(context: Listener.LoaderContext) {
    super(context, { name: 'ModMessageSnapshots', event: Events.Raw });
  }

  public override run(packet: GatewayDispatchPayload) {
    if (
      packet.t !== GatewayDispatchEvents.MessageCreate &&
      packet.t !== GatewayDispatchEvents.MessageUpdate
    ) {
      return;
    }
    const message = packet.d as GatewayMessageCreateDispatchData | GatewayMessageUpdateDispatchData;
    if (!message.author || !message.guild_id) return;
    rememberMessageSnapshot({
      id: message.id,
      guild_id: message.guild_id,
      channel_id: message.channel_id,
      author: message.author,
      content: message.content,
      components: message.components,
      type: message.type,
      webhook_id: message.webhook_id,
    });
  }
}
