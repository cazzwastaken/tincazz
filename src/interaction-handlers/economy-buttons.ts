import { type InteractionHandler, InteractionHandlerTypes } from '@sapphire/framework';
import type { ButtonInteraction } from 'discord.js';
import { setDailyReminder } from '../features/economy/daily-reminder.js';
import { decodeEconomyButton, type EconomyButton, runClaim } from '../features/economy/index.js';
import { ServerInteractionHandler } from '../features/install/index.js';
import { cardReply, errorReply } from '../features/ui/index.js';

const notYours = 'This is not your daily card. Run `/daily` for your own.';

/** The Collect and Remind me buttons of the daily card: its owner only. */
export class EconomyButtonsHandler extends ServerInteractionHandler {
  public constructor(
    context: InteractionHandler.LoaderContext,
    options: InteractionHandler.Options,
  ) {
    super(context, { ...options, interactionHandlerType: InteractionHandlerTypes.Button });
  }

  public override parseServer(interaction: ButtonInteraction) {
    const button = decodeEconomyButton(interaction.customId);
    return button ? this.some(button) : this.none();
  }

  public override async run(interaction: ButtonInteraction, button: EconomyButton) {
    const { guildId, channelId, user } = interaction;
    if (!guildId) return;
    if (user.id !== button.userId) {
      return interaction.reply(errorReply(notYours));
    }
    if (button.action === 'collect') {
      const claim = runClaim('collect', this.container.db, guildId, user.id, Date.now());
      return interaction.reply('error' in claim ? errorReply(claim.error) : cardReply(claim.card));
    }
    const saved = setDailyReminder(
      this.container.db,
      {
        guildId,
        server: interaction.guild?.name ?? '',
        userId: user.id,
        channelId,
        messageId: interaction.message.id,
      },
      Date.now(),
    );
    return interaction.reply(
      'error' in saved ? errorReply(saved.error) : cardReply(saved.card, { ephemeral: true }),
    );
  }
}
