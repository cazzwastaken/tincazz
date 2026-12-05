import { type InteractionHandler, InteractionHandlerTypes } from '@sapphire/framework';
import type { ButtonInteraction } from 'discord.js';
import {
  type AppealId,
  acceptAppeal,
  decodeAppealId,
  denyAppealButton,
} from '../features/appeals/index.js';
import { ServerInteractionHandler } from '../features/install/index.js';

/** Accept and Deny on an appeal card in the appeals channel (Ban Members, checked at the press). */
export class AppealDecisionHandler extends ServerInteractionHandler {
  public constructor(
    context: InteractionHandler.LoaderContext,
    options: InteractionHandler.Options,
  ) {
    super(context, { ...options, interactionHandlerType: InteractionHandlerTypes.Button });
  }

  public override parseServer(interaction: ButtonInteraction) {
    const id = decodeAppealId(interaction.customId, 'accept', 'deny');
    // Only on a card in the server the ID names.
    return id && id.guildId === interaction.guildId ? this.some(id) : this.none();
  }

  public override run(interaction: ButtonInteraction, id: AppealId) {
    const { db } = this.container;
    return id.kind === 'accept'
      ? acceptAppeal(interaction, db, id)
      : denyAppealButton(interaction, db, id);
  }
}
