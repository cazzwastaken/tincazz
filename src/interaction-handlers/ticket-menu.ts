import { type InteractionHandler, InteractionHandlerTypes } from '@sapphire/framework';
import type { StringSelectMenuInteraction } from 'discord.js';
import { ServerInteractionHandler } from '../features/install/index.js';
import {
  decodeTicketId,
  decodeTicketMenuValue,
  startTicket,
  ticketPanelKey,
  ticketPanels,
} from '../features/tickets/index.js';

/** A ticket panel's menu: the chosen type's form, or its ticket. */
export class TicketMenuHandler extends ServerInteractionHandler {
  public constructor(
    context: InteractionHandler.LoaderContext,
    options: InteractionHandler.Options,
  ) {
    super(context, { ...options, interactionHandlerType: InteractionHandlerTypes.SelectMenu });
  }

  public override parseServer(interaction: StringSelectMenuInteraction) {
    if (!interaction.isStringSelectMenu()) return this.none();
    const id = decodeTicketId(interaction.customId);
    const categoryId = decodeTicketMenuValue(interaction.values[0]);
    return id?.kind === 'select' && id.guildId === interaction.guildId && categoryId !== undefined
      ? this.some({ guildId: id.guildId, panelId: id.panelId, categoryId })
      : this.none();
  }

  public override async run(
    interaction: StringSelectMenuInteraction,
    { guildId, panelId, categoryId }: { guildId: string; panelId: number; categoryId: number },
  ) {
    try {
      return await startTicket(interaction, panelId, categoryId);
    } finally {
      // The member's client keeps showing their choice until the panel is drawn again.
      ticketPanels.scheduleRefresh(ticketPanelKey(guildId, panelId));
    }
  }
}
