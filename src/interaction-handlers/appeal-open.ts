import { InteractionHandler, InteractionHandlerTypes } from '@sapphire/framework';
import { type ButtonInteraction, MessageFlags } from 'discord.js';
import {
  type AppealDmId,
  appealModal,
  appealPress,
  decodeAppealId,
  submitAppeal,
} from '../features/appeals/index.js';
import { card, cardReply } from '../features/ui/index.js';

/**
 * The Appeal button under a ban DM. It lives in a DM, where there is no server, so it is not a
 * `ServerInteractionHandler` (it is listed in `dmHandlers`): the server and the ban case come from
 * the custom ID, and only that case's banned user can open the form. Pressed again, it shows what
 * came of the appeal, or checks on an open one (posting its card again if it went missing).
 */
export class AppealOpenHandler extends InteractionHandler {
  public constructor(
    context: InteractionHandler.LoaderContext,
    options: InteractionHandler.Options,
  ) {
    super(context, { ...options, interactionHandlerType: InteractionHandlerTypes.Button });
  }

  public override parse(interaction: ButtonInteraction) {
    // Only ever sent in a DM; the same ID anywhere else is ignored.
    if (interaction.guildId !== null) return this.none();
    const id = decodeAppealId(interaction.customId, 'open');
    return id ? this.some(id) : this.none();
  }

  public override async run(interaction: ButtonInteraction, id: AppealDmId) {
    const { client, db } = this.container;
    // The form has to be the first answer, so these checks read only the database and cache.
    const press = appealPress(client, db, id, interaction.user.id);
    if (press.kind === 'form') return interaction.showModal(appealModal(id));
    if (press.kind === 'answer') {
      return interaction.reply(cardReply(card(press.accent, press.text), { ephemeral: true }));
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const checked = await submitAppeal(client, db, id, interaction.user, undefined);
    return interaction.editReply(cardReply(card(checked.accent, checked.text)));
  }
}
