import { Events, Listener } from '@sapphire/framework';
import type {
  GuildTextBasedChannel,
  Message,
  PartialMessage,
  ReadonlyCollection,
  Snowflake,
} from 'discord.js';
import { gatePanel } from '../features/gate/index.js';

/** Posts the join gate panel again when a purge removes it. */
export class GatePanelBulkDeleteListener extends Listener {
  public constructor(context: Listener.LoaderContext) {
    super(context, { name: 'GatePanelBulkDelete', event: Events.MessageBulkDelete });
  }

  public override run(
    messages: ReadonlyCollection<Snowflake, Message<true> | PartialMessage<true>>,
    channel: GuildTextBasedChannel,
  ) {
    void gatePanel.onBulkDeleted(channel.guildId, messages.keys()).catch((error: unknown) => {
      this.container.logger.error(`gate panel bulk delete handling failed in ${channel.id}`, error);
    });
  }
}
