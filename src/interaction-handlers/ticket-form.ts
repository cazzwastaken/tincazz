import { type InteractionHandler, InteractionHandlerTypes } from '@sapphire/framework';
import type { ModalSubmitInteraction } from 'discord.js';
import { ServerInteractionHandler } from '../features/install/index.js';
import { decodeTicketId, submitTicketForm } from '../features/tickets/index.js';

/** A ticket type's form: opens the ticket with the answers. */
export class TicketFormHandler extends ServerInteractionHandler {
  public constructor(
    context: InteractionHandler.LoaderContext,
    options: InteractionHandler.Options,
  ) {
    super(context, { ...options, interactionHandlerType: InteractionHandlerTypes.ModalSubmit });
  }

  public override parseServer(interaction: ModalSubmitInteraction) {
    const id = decodeTicketId(interaction.customId);
    return id?.kind === 'form' && id.guildId === interaction.guildId
      ? this.some({ panelId: id.panelId, categoryId: id.categoryId })
      : this.none();
  }

  public override run(
    interaction: ModalSubmitInteraction,
    { panelId, categoryId }: { panelId: number; categoryId: number },
  ) {
    return submitTicketForm(interaction, panelId, categoryId);
  }
}
