import { InteractionHandler, InteractionHandlerTypes } from '@sapphire/framework';
import type { ButtonInteraction } from 'discord.js';
import {
  type AppealId,
  appealModal,
  appealOpenProblem,
  decodeAppealId,
} from '../features/appeals/index.js';
import { errorReply } from '../features/ui/index.js';

/**
 * The Appeal button under a ban DM. It lives in a DM, where there is no server, so it is not a
 * `ServerInteractionHandler` (it is listed in `dmHandlers`): the server and the ban case come from
 * the custom ID, and only that case's banned user can open the form.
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

  public override async run(interaction: ButtonInteraction, id: AppealId) {
    const { client, db } = this.container;
    // The form has to be the first answer, so these checks read only the database and cache.
    const problem = appealOpenProblem(client, db, id, interaction.user.id);
    if (problem) return interaction.reply(errorReply(problem));
    return interaction.showModal(appealModal(id.guildId, id.caseId));
  }
}
