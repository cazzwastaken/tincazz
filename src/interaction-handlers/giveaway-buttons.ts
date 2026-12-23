import { type InteractionHandler, InteractionHandlerTypes } from '@sapphire/framework';
import type { ButtonInteraction } from 'discord.js';
import { decodeGiveawayId, type GiveawayButton } from '../features/giveaways/custom-ids.js';
import {
  claimButton,
  detailsButton,
  enterGiveawayButton,
  entrantsButton,
  leaveGiveawayButton,
} from '../features/giveaways/interactions.js';
import { ServerInteractionHandler } from '../features/install/index.js';

const actions: Record<GiveawayButton, (interaction: ButtonInteraction) => Promise<unknown>> = {
  enter: enterGiveawayButton,
  leave: leaveGiveawayButton,
  entrants: entrantsButton,
  details: detailsButton,
  claim: claimButton,
};

/** A giveaway card's Enter, Entrants and Details, Leave, entrant paging and Claim. */
export class GiveawayButtonsHandler extends ServerInteractionHandler {
  public constructor(
    context: InteractionHandler.LoaderContext,
    options: InteractionHandler.Options,
  ) {
    super(context, { ...options, interactionHandlerType: InteractionHandlerTypes.Button });
  }

  public override parseServer(interaction: ButtonInteraction) {
    const id = decodeGiveawayId(interaction.customId);
    return id !== null && id.guildId === interaction.guildId
      ? this.some<GiveawayButton>(id.kind)
      : this.none();
  }

  public override run(interaction: ButtonInteraction, kind: GiveawayButton) {
    return actions[kind](interaction);
  }
}
