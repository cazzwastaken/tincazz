import { type InteractionHandler, InteractionHandlerTypes } from '@sapphire/framework';
import type { ButtonInteraction } from 'discord.js';
import { ServerInteractionHandler } from '../features/install/index.js';
import { decodePurgeId, type PurgeButtonId, purgeButton } from '../features/moderation/index.js';

/** Confirm and Cancel on a `/mod-channel purge` prompt. */
export class ModPurgeButtonsHandler extends ServerInteractionHandler {
  public constructor(
    context: InteractionHandler.LoaderContext,
    options: InteractionHandler.Options,
  ) {
    super(context, { ...options, interactionHandlerType: InteractionHandlerTypes.Button });
  }

  public override parseServer(interaction: ButtonInteraction) {
    const id = decodePurgeId(interaction.customId);
    return id ? this.some(id) : this.none();
  }

  public override run(interaction: ButtonInteraction, id: PurgeButtonId) {
    return purgeButton(interaction, this.container.db, id);
  }
}
