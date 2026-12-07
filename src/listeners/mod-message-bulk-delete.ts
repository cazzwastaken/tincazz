import { Listener } from '@sapphire/framework';
import { type ClientEvents, Events } from 'discord.js';
import { onLogMessageBulkDelete, onModMessageBulkDelete } from '../features/moderation/index.js';
import { forgetMessageSnapshot } from '../features/moderation/message-snapshots.js';

export class ModMessageBulkDeleteListener extends Listener {
  public constructor(context: Listener.LoaderContext) {
    super(context, { event: Events.MessageBulkDelete });
  }

  public override async run(...args: ClientEvents[Events.MessageBulkDelete]) {
    try {
      await Promise.all([onModMessageBulkDelete(...args), onLogMessageBulkDelete(...args)]);
    } finally {
      for (const id of args[0].keys()) forgetMessageSnapshot(id);
    }
  }
}
