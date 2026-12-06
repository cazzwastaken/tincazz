import { type InteractionHandler, InteractionHandlerTypes } from '@sapphire/framework';
import type { ModalSubmitInteraction } from 'discord.js';
import {
  type AppealId,
  appealTextInputId,
  decodeAppealId,
  denyAppeal,
} from '../features/appeals/index.js';
import { ServerInteractionHandler } from '../features/install/index.js';

/** The optional reason form of Deny on an appeal card. */
export class AppealDenyFormHandler extends ServerInteractionHandler {
  public constructor(
    context: InteractionHandler.LoaderContext,
    options: InteractionHandler.Options,
  ) {
    super(context, { ...options, interactionHandlerType: InteractionHandlerTypes.ModalSubmit });
  }

  public override parseServer(interaction: ModalSubmitInteraction) {
    const id = decodeAppealId(interaction.customId, 'deny-form');
    return id && id.guildId === interaction.guildId ? this.some(id) : this.none();
  }

  public override run(interaction: ModalSubmitInteraction, id: AppealId) {
    const reason = interaction.fields.getTextInputValue(appealTextInputId) ?? '';
    return denyAppeal(interaction, this.container.db, id, reason);
  }
}
