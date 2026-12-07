import { Listener } from '@sapphire/framework';
import {
  Events,
  GatewayDispatchEvents,
  type GatewayDispatchPayload,
  type GatewayMessageCreateDispatchData,
  type GatewayMessageUpdateDispatchData,
} from 'discord.js';
import { rememberMessageSnapshot } from '../features/moderation/message-snapshots.js';
import { retainModMessageAttachments } from '../features/moderation/messages.js';

/** Retains recent evidence before Discord deletes the original message and its files. */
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
    const snapshot = rememberMessageSnapshot(message);
    if (snapshot && message.attachments?.length) retainModMessageAttachments(snapshot);
  }
}
