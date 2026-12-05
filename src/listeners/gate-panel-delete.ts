import { Events, Listener } from '@sapphire/framework';
import type { Message, PartialMessage } from 'discord.js';
import { gatePanel } from '../features/gate/index.js';

/** Posts the join gate panel again when someone deletes it. */
export class GatePanelDeleteListener extends Listener {
  public constructor(context: Listener.LoaderContext) {
    super(context, { name: 'GatePanelDelete', event: Events.MessageDelete });
  }

  public override run(message: Message | PartialMessage) {
    // Partials carry only the IDs, which is all the panel check needs.
    void gatePanel.onDeleted({ id: message.id, guildId: message.guildId }).catch((error) => {
      this.container.logger.error(`gate panel delete handling failed for ${message.id}`, error);
    });
  }
}
