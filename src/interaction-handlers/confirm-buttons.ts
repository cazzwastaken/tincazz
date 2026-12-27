import { type InteractionHandler, InteractionHandlerTypes } from '@sapphire/framework';
import type { ButtonInteraction } from 'discord.js';
import { giveawayCancelConfirm } from '../features/giveaways/manage.js';
import { ServerInteractionHandler } from '../features/install/index.js';
import { massBanConfirm } from '../features/raid/index.js';
import { rolePanelDeleteConfirm } from '../features/role-panels/index.js';
import { roleRunConfirm } from '../features/roles/index.js';
import { categoryRemoveConfirm, panelDeleteConfirm } from '../features/tickets/index.js';
import {
  type ConfirmAction,
  type ConfirmButtonId,
  confirmButton,
  decodeConfirmId,
} from '../features/ui/confirm.js';

/** What Confirm does, one action per `confirmKinds` name. */
const actions = [
  roleRunConfirm,
  giveawayCancelConfirm,
  panelDeleteConfirm,
  categoryRemoveConfirm,
  massBanConfirm,
  rolePanelDeleteConfirm,
] as readonly ConfirmAction<never>[];

/** Confirm and Cancel on the prompt of a destructive staff command. */
export class ConfirmButtonsHandler extends ServerInteractionHandler {
  public constructor(
    context: InteractionHandler.LoaderContext,
    options: InteractionHandler.Options,
  ) {
    super(context, { ...options, interactionHandlerType: InteractionHandlerTypes.Button });
  }

  public override parseServer(interaction: ButtonInteraction) {
    const id = decodeConfirmId(interaction.customId);
    return id ? this.some(id) : this.none();
  }

  public override run(interaction: ButtonInteraction, id: ConfirmButtonId) {
    return confirmButton(interaction, id, actions, this.container.db);
  }
}
