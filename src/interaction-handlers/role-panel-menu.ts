import { type InteractionHandler, InteractionHandlerTypes } from '@sapphire/framework';
import type { StringSelectMenuInteraction } from 'discord.js';
import { ServerInteractionHandler } from '../features/install/index.js';
import {
  answerRolePanelPress,
  decodeRolePanelId,
  decodeRolePanelValue,
  rolePanelCards,
  rolePanelKey,
} from '../features/role-panels/index.js';

/** A role panel's menu: gives, takes or swaps the chosen role. */
export class RolePanelMenuHandler extends ServerInteractionHandler {
  public constructor(
    context: InteractionHandler.LoaderContext,
    options: InteractionHandler.Options,
  ) {
    super(context, { ...options, interactionHandlerType: InteractionHandlerTypes.SelectMenu });
  }

  public override parseServer(interaction: StringSelectMenuInteraction) {
    if (!interaction.isStringSelectMenu()) return this.none();
    const id = decodeRolePanelId(interaction.customId);
    const roleId = decodeRolePanelValue(interaction.values[0]);
    return id?.kind === 'menu' && id.guildId === interaction.guildId && roleId
      ? this.some({ guildId: id.guildId, panelId: id.panelId, roleId })
      : this.none();
  }

  public override async run(
    interaction: StringSelectMenuInteraction,
    { guildId, panelId, roleId }: { guildId: string; panelId: number; roleId: string },
  ) {
    try {
      return await answerRolePanelPress(interaction, panelId, roleId);
    } finally {
      // The member's client keeps showing their choice, and won't send it again, until the panel
      // is drawn again.
      rolePanelCards.scheduleRefresh(rolePanelKey(guildId, panelId));
    }
  }
}
