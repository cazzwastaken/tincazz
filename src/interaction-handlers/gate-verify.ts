import { type InteractionHandler, InteractionHandlerTypes } from '@sapphire/framework';
import { type ButtonInteraction, MessageFlags } from 'discord.js';
import { gateReplies, isGateVerifyId, verifyMember } from '../features/gate/index.js';
import { ServerInteractionHandler } from '../features/install/index.js';
import { accents, card, cardReply } from '../features/ui/index.js';

/** The Verify button on the join gate panel: gives the verification role, privately. */
export class GateVerifyHandler extends ServerInteractionHandler {
  public constructor(
    context: InteractionHandler.LoaderContext,
    options: InteractionHandler.Options,
  ) {
    super(context, { ...options, interactionHandlerType: InteractionHandlerTypes.Button });
  }

  public override parseServer(interaction: ButtonInteraction) {
    return interaction.guildId !== null && isGateVerifyId(interaction.customId)
      ? this.some()
      : this.none();
  }

  public override async run(interaction: ButtonInteraction) {
    const guild = interaction.guild;
    if (!guild) return;
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    // Fresh, so the roles and screening state are current.
    const member = await guild.members
      .fetch({ user: interaction.user.id, force: true })
      .catch(() => undefined);
    const text = member
      ? await verifyMember(this.container.db, guild, member)
      : gateReplies.noMember;
    const accent =
      text === gateReplies.verified
        ? accents.win
        : text === gateReplies.already
          ? accents.brand
          : accents.error;
    return interaction.editReply(cardReply(card(accent, text)));
  }
}
