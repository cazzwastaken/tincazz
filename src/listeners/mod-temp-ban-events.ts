import { Listener } from '@sapphire/framework';
import { Events, GatewayDispatchEvents, type GatewayDispatchPayload } from 'discord.js';
import { onExternalBanAudit } from '../features/moderation/index.js';

/**
 * Forgets a timed ban when someone other than this bot bans or unbans the user. Raw events, so it
 * does not depend on discord.js building the entry or on the mod log budget.
 */
export class ModTempBanEventsListener extends Listener {
  public constructor(context: Listener.LoaderContext) {
    super(context, { name: 'ModTempBanEvents', event: Events.Raw });
  }

  public override run(packet: GatewayDispatchPayload) {
    if (packet.t !== GatewayDispatchEvents.GuildAuditLogEntryCreate) return;
    try {
      onExternalBanAudit(this.container.db, packet.d, this.container.client.user?.id);
    } catch {
      this.container.logger.error(`Could not forget a timed ban in ${packet.d.guild_id}`);
    }
  }
}
