import { Listener } from '@sapphire/framework';
import { type ClientEvents, Events } from 'discord.js';
import { onAntinukeAuditEntry, onAntinukeRoleAudit } from '../features/antinuke/index.js';

/** Counts raw audit log entries for anti-nuke, apart from the mod log and its budget. */
export class AntinukeAuditLogListener extends Listener {
  public constructor(context: Listener.LoaderContext) {
    super(context, { name: 'AntinukeAuditLog', event: Events.GuildAuditLogEntryCreate });
  }

  public override run(...[entry, guild]: ClientEvents[Events.GuildAuditLogEntryCreate]) {
    onAntinukeAuditEntry(entry, guild);
    onAntinukeRoleAudit(entry, guild);
  }
}
