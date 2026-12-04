import { type InteractionHandler, InteractionHandlerTypes } from '@sapphire/framework';
import type { ButtonInteraction } from 'discord.js';
import { ServerInteractionHandler } from '../features/install/index.js';
import {
  decodeHistoryId,
  type HistoryButtonId,
  historyButton,
} from '../features/moderation/index.js';

/** Older and Newer on a `/mod history` page. */
export class ModHistoryButtonsHandler extends ServerInteractionHandler {
  public constructor(
    context: InteractionHandler.LoaderContext,
    options: InteractionHandler.Options,
  ) {
    super(context, { ...options, interactionHandlerType: InteractionHandlerTypes.Button });
  }

  public override parseServer(interaction: ButtonInteraction) {
    const id = decodeHistoryId(interaction.customId);
    return id ? this.some(id) : this.none();
  }

  public override run(interaction: ButtonInteraction, id: HistoryButtonId) {
    return historyButton(interaction, this.container.db, id);
  }
}
