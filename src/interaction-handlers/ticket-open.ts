import { type InteractionHandler, InteractionHandlerTypes } from '@sapphire/framework';
import type { ButtonInteraction } from 'discord.js';
import { ServerInteractionHandler } from '../features/install/index.js';
import { decodeTicketId, startTicket } from '../features/tickets/index.js';

/** A ticket panel's button: shows its type's form, or opens the ticket. */
export class TicketOpenHandler extends ServerInteractionHandler {
  public constructor(
    context: InteractionHandler.LoaderContext,
    options: InteractionHandler.Options,
  ) {
    super(context, { ...options, interactionHandlerType: InteractionHandlerTypes.Button });
  }

  public override parseServer(interaction: ButtonInteraction) {
    const id = decodeTicketId(interaction.customId);
    return id?.kind === 'open' && id.guildId === interaction.guildId
      ? this.some({ panelId: id.panelId, categoryId: id.categoryId })
      : this.none();
  }

  public override run(
    interaction: ButtonInteraction,
    { panelId, categoryId }: { panelId: number; categoryId: number },
  ) {
    return startTicket(interaction, panelId, categoryId);
  }
}
