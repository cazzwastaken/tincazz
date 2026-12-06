import { Listener } from '@sapphire/framework';
import { type ClientEvents, Events } from 'discord.js';
import { onModAutoModExecution } from '../features/moderation/index.js';

export class ModAutoModListener extends Listener {
  public constructor(context: Listener.LoaderContext) {
    super(context, { event: Events.AutoModerationActionExecution });
  }

  public override run(...args: ClientEvents[Events.AutoModerationActionExecution]) {
    return onModAutoModExecution(...args);
  }
}
