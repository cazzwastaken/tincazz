import { Events, Listener } from '@sapphire/framework';
import type {
  GuildTextBasedChannel,
  Message,
  PartialMessage,
  ReadonlyCollection,
  Snowflake,
} from 'discord.js';
import { rolePanelCards } from '../features/role-panels/index.js';

/** Posts the role panels a purge removed again. */
export class RolePanelBulkDeleteListener extends Listener {
  public constructor(context: Listener.LoaderContext) {
    super(context, { name: 'RolePanelBulkDelete', event: Events.MessageBulkDelete });
  }

  public override run(
    messages: ReadonlyCollection<Snowflake, Message<true> | PartialMessage<true>>,
    channel: GuildTextBasedChannel,
  ) {
    void rolePanelCards.onBulkDeleted(channel.guildId, messages.keys()).catch((error: unknown) => {
      this.container.logger.error(`role panel bulk delete handling failed in ${channel.id}`, error);
    });
  }
}
