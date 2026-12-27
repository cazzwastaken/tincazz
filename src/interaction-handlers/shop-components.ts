import { type InteractionHandler, InteractionHandlerTypes } from '@sapphire/framework';
import type { ButtonInteraction } from 'discord.js';
import { ServerInteractionHandler } from '../features/install/index.js';
import { decodeShopId, type ShopId, shopPress } from '../features/shop/index.js';

/** Every control of the shop card: its owner only. */
export class ShopComponentsHandler extends ServerInteractionHandler {
  public constructor(
    context: InteractionHandler.LoaderContext,
    options: InteractionHandler.Options,
  ) {
    super(context, { ...options, interactionHandlerType: InteractionHandlerTypes.Button });
  }

  public override parseServer(interaction: ButtonInteraction) {
    const id = decodeShopId(interaction.customId);
    return id ? this.some(id) : this.none();
  }

  public override async run(interaction: ButtonInteraction, id: ShopId) {
    return shopPress(interaction, id, this.container.db);
  }
}
