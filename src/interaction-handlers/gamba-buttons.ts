import { type InteractionHandler, InteractionHandlerTypes } from '@sapphire/framework';
import type { ButtonInteraction } from 'discord.js';
import { runAnimatedGame } from '../features/animation/index.js';
import {
  assignJackpotRole,
  decodeSpinId,
  notYourSpin,
  type SpinButtonId,
  showButtonSpin,
  spin,
  spinErrorText,
} from '../features/gamba/index.js';
import { ServerInteractionHandler } from '../features/install/index.js';
import { gameChannelDenied } from '../features/settings/index.js';
import { errorReply } from '../features/ui/index.js';

export class GambaButtonsHandler extends ServerInteractionHandler {
  public constructor(
    context: InteractionHandler.LoaderContext,
    options: InteractionHandler.Options,
  ) {
    super(context, { ...options, interactionHandlerType: InteractionHandlerTypes.Button });
  }

  public override parseServer(interaction: ButtonInteraction) {
    const id = decodeSpinId(interaction.customId);
    return id ? this.some(id) : this.none();
  }

  public override async run(interaction: ButtonInteraction, id: SpinButtonId) {
    const denied = gameChannelDenied(
      this.container.db,
      interaction.guildId as string,
      interaction.channelId,
      interaction.channel,
    );
    if (denied) return interaction.reply(errorReply(denied));
    const userId = interaction.user.id;
    if (userId !== id.userId) {
      return interaction.reply(errorReply(notYourSpin));
    }

    return runAnimatedGame({
      settle: () =>
        spin(
          this.container.db,
          { guildId: interaction.guildId as string, userId, bet: String(id.bet) },
          Date.now(),
          {
            assignJackpotRole: (roleId) =>
              assignJackpotRole(
                interaction.inCachedGuild() ? interaction.member : null,
                userId,
                roleId,
              ),
          },
        ),
      errorText: spinErrorText,
      reject: (text) => interaction.reply(errorReply(text)),
      show: (messages) => showButtonSpin(interaction, messages),
    });
  }
}
