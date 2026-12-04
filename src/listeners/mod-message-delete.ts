import { Listener } from '@sapphire/framework';
import { type ClientEvents, Events } from 'discord.js';
import { onModMessageDelete } from '../features/moderation/messages.js';

export class ModMessageDeleteListener extends Listener {
  public constructor(context: Listener.LoaderContext) {
    super(context, { event: Events.MessageDelete });
  }

  public override run(...args: ClientEvents[Events.MessageDelete]) {
    return onModMessageDelete(...args);
  }
}
