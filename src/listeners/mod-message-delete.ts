import { Listener } from '@sapphire/framework';
import { type ClientEvents, Events } from 'discord.js';
import { onLogMessageDelete, onModMessageDelete } from '../features/moderation/index.js';
import {
  forgetMessageSnapshot,
  messageSnapshot,
} from '../features/moderation/message-snapshots.js';

export class ModMessageDeleteListener extends Listener {
  public constructor(context: Listener.LoaderContext) {
    super(context, { event: Events.MessageDelete });
  }

  public override async run(...args: ClientEvents[Events.MessageDelete]) {
    const [message] = args;
    const snapshot = message.guild
      ? messageSnapshot(message.guild.id, message.channelId, message.id)
      : undefined;
    try {
      await Promise.all([
        onModMessageDelete(...args, snapshot),
        onLogMessageDelete(...args, snapshot),
      ]);
    } finally {
      forgetMessageSnapshot(message.id);
    }
  }
}
