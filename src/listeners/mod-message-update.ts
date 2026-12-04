import { Listener } from '@sapphire/framework';
import { type ClientEvents, Events } from 'discord.js';
import { onModMessageUpdate } from '../features/moderation/messages.js';

export class ModMessageUpdateListener extends Listener {
  public constructor(context: Listener.LoaderContext) {
    super(context, { event: Events.MessageUpdate });
  }

  public override run(...args: ClientEvents[Events.MessageUpdate]) {
    return onModMessageUpdate(...args);
  }
}
