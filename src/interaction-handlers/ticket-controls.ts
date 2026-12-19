import { type InteractionHandler, InteractionHandlerTypes } from '@sapphire/framework';
import type { ButtonInteraction } from 'discord.js';
import { ServerInteractionHandler } from '../features/install/index.js';
import { decodeTicketId, ticketControl } from '../features/tickets/index.js';

type Control = { kind: 'claim' | 'unclaim' | 'close'; ticketId: number };

/** Claim, Unclaim and Close on a ticket's first message. */
export class TicketControlsHandler extends ServerInteractionHandler {
  public constructor(
    context: InteractionHandler.LoaderContext,
    options: InteractionHandler.Options,
  ) {
    super(context, { ...options, interactionHandlerType: InteractionHandlerTypes.Button });
  }

  public override parseServer(interaction: ButtonInteraction) {
    const id = decodeTicketId(interaction.customId);
    if (id?.guildId !== interaction.guildId) return this.none();
    return id?.kind === 'claim' || id?.kind === 'unclaim' || id?.kind === 'close'
      ? this.some<Control>({ kind: id.kind, ticketId: id.ticketId })
      : this.none();
  }

  public override run(interaction: ButtonInteraction, { kind, ticketId }: Control) {
    return ticketControl(interaction, kind, ticketId);
  }
}
