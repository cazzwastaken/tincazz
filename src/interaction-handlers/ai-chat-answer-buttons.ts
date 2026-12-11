import { type InteractionHandler, InteractionHandlerTypes } from '@sapphire/framework';
import type { ButtonInteraction } from 'discord.js';
import {
  type AnswerAction,
  answerAgain,
  createAiChatDeps,
  decodeAnswerAction,
  openAnswerThread,
} from '../features/ai-chat/index.js';
import { ServerInteractionHandler } from '../features/install/index.js';

/** The Regenerate, Shorter and Thread buttons under an AI chat answer. */
export class AiChatAnswerButtonsHandler extends ServerInteractionHandler {
  public constructor(
    context: InteractionHandler.LoaderContext,
    options: InteractionHandler.Options,
  ) {
    super(context, {
      ...options,
      interactionHandlerType: InteractionHandlerTypes.MessageComponent,
    });
  }

  public override parseServer(interaction: ButtonInteraction) {
    if (!interaction.isButton()) return this.none();
    const action = decodeAnswerAction(interaction.customId);
    return action ? this.some<AnswerAction>(action) : this.none();
  }

  public override async run(interaction: ButtonInteraction, action: AnswerAction) {
    const deps = createAiChatDeps(this.container);
    if (action === 'thread') return openAnswerThread(interaction, deps);
    return answerAgain(interaction, deps, action);
  }
}
