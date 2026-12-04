import { Listener } from '@sapphire/framework';
import { type ClientEvents, Events } from 'discord.js';
import { onModMessageBulkDelete } from '../features/moderation/messages.js';

export class ModMessageBulkDeleteListener extends Listener {
  public constructor(context: Listener.LoaderContext) {
    super(context, { event: Events.MessageBulkDelete });
  }

  public override run(...args: ClientEvents[Events.MessageBulkDelete]) {
    return onModMessageBulkDelete(...args);
  }
}
