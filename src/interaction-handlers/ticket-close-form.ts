import { type InteractionHandler, InteractionHandlerTypes } from '@sapphire/framework';
import type { ModalSubmitInteraction } from 'discord.js';
import { ServerInteractionHandler } from '../features/install/index.js';
import { decodeTicketId, submitCloseForm } from '../features/tickets/index.js';

/** The close form of a ticket's Close button: closes it with the reason given. */
export class TicketCloseFormHandler extends ServerInteractionHandler {
  public constructor(
    context: InteractionHandler.LoaderContext,
    options: InteractionHandler.Options,
  ) {
    super(context, { ...options, interactionHandlerType: InteractionHandlerTypes.ModalSubmit });
  }

  public override parseServer(interaction: ModalSubmitInteraction) {
    const id = decodeTicketId(interaction.customId);
    return id?.kind === 'reason' && id.guildId === interaction.guildId
      ? this.some(id.ticketId)
      : this.none();
  }

  public override run(interaction: ModalSubmitInteraction, ticketId: number) {
    return submitCloseForm(interaction, ticketId);
  }
}
