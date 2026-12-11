import { type InteractionHandler, InteractionHandlerTypes } from '@sapphire/framework';
import type { ModalSubmitInteraction } from 'discord.js';
import { aiChatPromptSubmit, promptModalId } from '../features/ai-chat/index.js';
import { ServerInteractionHandler } from '../features/install/index.js';

/** The form of `/settings aichat prompt`: saves (or, when empty, clears) the server's instructions. */
export class AiChatPromptModalHandler extends ServerInteractionHandler {
  public constructor(
    context: InteractionHandler.LoaderContext,
    options: InteractionHandler.Options,
  ) {
    super(context, { ...options, interactionHandlerType: InteractionHandlerTypes.ModalSubmit });
  }

  public override parseServer(interaction: ModalSubmitInteraction) {
    return interaction.customId === promptModalId && interaction.guildId !== null
      ? this.some(true)
      : this.none();
  }

  public override async run(interaction: ModalSubmitInteraction) {
    return aiChatPromptSubmit(interaction, this.container.db);
  }
}
