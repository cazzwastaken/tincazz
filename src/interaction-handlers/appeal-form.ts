import { InteractionHandler, InteractionHandlerTypes } from '@sapphire/framework';
import { MessageFlags, type ModalSubmitInteraction } from 'discord.js';
import {
  type AppealDmId,
  appealTextInputId,
  decodeAppealId,
  submitAppeal,
} from '../features/appeals/index.js';
import { card, cardReply } from '../features/ui/index.js';

/**
 * The appeal form a banned user sends from their ban DM. Like the Appeal button it is a DM
 * handler (`dmHandlers`), not a server one: everything is checked again before the appeal is
 * posted for staff.
 */
export class AppealFormHandler extends InteractionHandler {
  public constructor(
    context: InteractionHandler.LoaderContext,
    options: InteractionHandler.Options,
  ) {
    super(context, { ...options, interactionHandlerType: InteractionHandlerTypes.ModalSubmit });
  }

  public override parse(interaction: ModalSubmitInteraction) {
    if (interaction.guildId !== null) return this.none();
    const id = decodeAppealId(interaction.customId, 'form');
    return id ? this.some(id) : this.none();
  }

  public override async run(interaction: ModalSubmitInteraction, id: AppealDmId) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const raw = interaction.fields.getTextInputValue(appealTextInputId);
    const { client, db } = this.container;
    const sent = await submitAppeal(client, db, id, interaction.user, raw);
    return interaction.editReply(cardReply(card(sent.accent, sent.text)));
  }
}
