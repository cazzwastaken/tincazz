import { Listener } from '@sapphire/framework';
import { Events, GatewayDispatchEvents, type GatewayDispatchPayload } from 'discord.js';
import { onBanAudit } from '../features/moderation/index.js';

/** Tracks ban changes even when discord.js can't build the entry or the mod log is full. */
export class ModTempBanEventsListener extends Listener {
  public constructor(context: Listener.LoaderContext) {
    super(context, { name: 'ModTempBanEvents', event: Events.Raw });
  }

  public override run(packet: GatewayDispatchPayload) {
    if (packet.t !== GatewayDispatchEvents.GuildAuditLogEntryCreate) return;
    try {
      onBanAudit(this.container.db, packet.d, this.container.client.user?.id);
    } catch {
      this.container.logger.error(`Could not track a timed ban change in ${packet.d.guild_id}`);
    }
  }
}
