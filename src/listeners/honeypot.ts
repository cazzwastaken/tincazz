import { Events, Listener } from '@sapphire/framework';
import type { Message } from 'discord.js';
import { handleHoneypotMessage, scheduleCardRefresh } from '../features/honeypot/index.js';
import { logMod } from '../features/logs/index.js';
import { track } from '../shutdown.js';

export class HoneypotListener extends Listener {
  public constructor(context: Listener.LoaderContext) {
    super(context, { name: 'Honeypot', event: Events.MessageCreate });
  }

  public override run(message: Message) {
    // Returned, so a shutdown waits for the unban that follows the ban.
    return handleHoneypotMessage(message, {
      db: this.container.db,
      botUserId: this.container.client.user?.id ?? '',
      now: Date.now,
      log: (guildId, event) => void track(logMod(guildId, event)),
      refreshCard: scheduleCardRefresh,
    });
  }
}
