import { type InteractionHandler, InteractionHandlerTypes } from '@sapphire/framework';
import type { ButtonInteraction } from 'discord.js';
import { ServerInteractionHandler } from '../features/install/index.js';
import { answerRolePanelPress, decodeRolePanelId } from '../features/role-panels/index.js';

/** A role panel's button: gives, takes or swaps that role. */
export class RolePanelButtonsHandler extends ServerInteractionHandler {
  public constructor(
    context: InteractionHandler.LoaderContext,
    options: InteractionHandler.Options,
  ) {
    super(context, { ...options, interactionHandlerType: InteractionHandlerTypes.Button });
  }

  public override parseServer(interaction: ButtonInteraction) {
    const id = decodeRolePanelId(interaction.customId);
    return id?.kind === 'button' && id.guildId === interaction.guildId
      ? this.some({ panelId: id.panelId, roleId: id.roleId })
      : this.none();
  }

  public override run(
    interaction: ButtonInteraction,
    { panelId, roleId }: { panelId: number; roleId: string },
  ) {
    return answerRolePanelPress(interaction, panelId, roleId);
  }
}
