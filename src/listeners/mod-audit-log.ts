import { Listener } from '@sapphire/framework';
import { type ClientEvents, Events } from 'discord.js';
import { onModAuditEntry } from '../features/moderation/index.js';

export class ModAuditLogListener extends Listener {
  public constructor(context: Listener.LoaderContext) {
    super(context, { event: Events.GuildAuditLogEntryCreate });
  }

  public override run(...args: ClientEvents[Events.GuildAuditLogEntryCreate]) {
    return onModAuditEntry(...args);
  }
}
