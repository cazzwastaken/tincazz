import { type InteractionHandler, InteractionHandlerTypes } from '@sapphire/framework';
import type { ButtonInteraction } from 'discord.js';
import { ServerInteractionHandler } from '../features/install/index.js';
import { decodeMessageUserId } from '../features/logs/custom-ids.js';
import { accents, card, cardReply } from '../features/ui/index.js';

/** Returns the ID behind a message log's Get User ID button, privately to the staff member. */
export class MessageLogUserHandler extends ServerInteractionHandler {
  public constructor(
    context: InteractionHandler.LoaderContext,
    options: InteractionHandler.Options,
  ) {
    super(context, { ...options, interactionHandlerType: InteractionHandlerTypes.Button });
  }

  public override parseServer(interaction: ButtonInteraction) {
    const userId = decodeMessageUserId(interaction.customId);
    return userId ? this.some(userId) : this.none();
  }

  public override run(interaction: ButtonInteraction, userId: string) {
    return interaction.reply(
      cardReply(card(accents.brand, `User ID: \`${userId}\``), { ephemeral: true }),
    );
  }
}
