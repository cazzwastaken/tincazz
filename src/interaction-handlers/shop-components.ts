import { type InteractionHandler, InteractionHandlerTypes } from '@sapphire/framework';
import type { ButtonInteraction, StringSelectMenuInteraction } from 'discord.js';
import { ServerInteractionHandler } from '../features/install/index.js';
import { decodeShopId, isShopView, type ShopPress, shopPress } from '../features/shop/index.js';

/** Every control of the shop card: its owner only. */
export class ShopComponentsHandler extends ServerInteractionHandler {
  public constructor(
    context: InteractionHandler.LoaderContext,
    options: InteractionHandler.Options,
  ) {
    super(context, {
      ...options,
      interactionHandlerType: InteractionHandlerTypes.MessageComponent,
    });
  }

  public override parseServer(interaction: ButtonInteraction | StringSelectMenuInteraction) {
    const id = decodeShopId(interaction.customId);
    if (!id) return this.none();
    if (id.kind !== 'pick') {
      return interaction.isButton() ? this.some<ShopPress>(id) : this.none();
    }
    const view = interaction.isStringSelectMenu() ? interaction.values[0] : undefined;
    return view !== undefined && isShopView(view)
      ? this.some<ShopPress>({ kind: 'open', userId: id.userId, view })
      : this.none();
  }

  public override async run(
    interaction: ButtonInteraction | StringSelectMenuInteraction,
    press: ShopPress,
  ) {
    return shopPress(interaction, press, this.container.db);
  }
}
