import { type InteractionHandler, InteractionHandlerTypes } from '@sapphire/framework';
import type { ButtonInteraction } from 'discord.js';
import { type AppealHistoryId, appealHistory, decodeAppealId } from '../features/appeals/index.js';
import { ServerInteractionHandler } from '../features/install/index.js';

/** History on an appeal card: the banned user's moderation history, privately. */
export class AppealHistoryHandler extends ServerInteractionHandler {
  public constructor(
    context: InteractionHandler.LoaderContext,
    options: InteractionHandler.Options,
  ) {
    super(context, { ...options, interactionHandlerType: InteractionHandlerTypes.Button });
  }

  public override parseServer(interaction: ButtonInteraction) {
    const id = decodeAppealId(interaction.customId, 'history');
    // Only on a card in the server the ID names.
    return id && id.guildId === interaction.guildId ? this.some(id) : this.none();
  }

  public override run(interaction: ButtonInteraction, id: AppealHistoryId) {
    return appealHistory(interaction, this.container.db, id);
  }
}
