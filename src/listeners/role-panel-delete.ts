import { Events, Listener } from '@sapphire/framework';
import type { Message, PartialMessage } from 'discord.js';
import { rolePanelCards } from '../features/role-panels/index.js';

/** Posts a role panel again when someone deletes it. */
export class RolePanelDeleteListener extends Listener {
  public constructor(context: Listener.LoaderContext) {
    super(context, { name: 'RolePanelDelete', event: Events.MessageDelete });
  }

  public override run(message: Message | PartialMessage) {
    // Partials carry only the IDs, which is all the panel check needs.
    void rolePanelCards.onDeleted({ id: message.id, guildId: message.guildId }).catch((error) => {
      this.container.logger.error(`role panel delete handling failed for ${message.id}`, error);
    });
  }
}
