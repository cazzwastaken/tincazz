import { type InteractionHandler, InteractionHandlerTypes } from '@sapphire/framework';
import type { ButtonInteraction } from 'discord.js';
import {
  decodeRestyleButton,
  linkedMessage,
  messages,
  produceQuote,
  type RestyleButton,
  restyledTheme,
  takeRestyleSlot,
} from '../features/imaging/index.js';
import { ServerInteractionHandler } from '../features/install/index.js';
import { errorReply } from '../features/ui/index.js';

/**
 * The Next and Surprise me buttons under a quote: re-render the same quote in place in another
 * theme. Only whoever made the quote may press them. The message is fetched again through
 * `linkedMessage` (the presser and the bot must still be able to read it) and quoted with the same
 * rules as `/quote`, through the image job queue. The buttons are only sent where the bot can
 * fetch the message, so this is a server handler: without the bot it answers privately.
 */
export class QuoteRestyleHandler extends ServerInteractionHandler {
  public constructor(
    context: InteractionHandler.LoaderContext,
    options: InteractionHandler.Options,
  ) {
    super(context, { ...options, interactionHandlerType: InteractionHandlerTypes.Button });
  }

  public override parseServer(interaction: ButtonInteraction) {
    const button = decodeRestyleButton(interaction.customId);
    return button ? this.some(button) : this.none();
  }

  public override async run(interaction: ButtonInteraction, button: RestyleButton) {
    if (interaction.user.id !== button.userId) {
      return interaction.reply(errorReply(messages.quoteRestyleNotYours));
    }
    if (!takeRestyleSlot(button.userId)) {
      return interaction.reply(errorReply(messages.quoteRestyleTooFast));
    }
    await interaction.deferUpdate();
    const target = await linkedMessage(interaction, `${button.channelId}-${button.messageId}`);
    if (!target) return interaction.followUp(errorReply(messages.quoteRestyleGone));
    const result = await produceQuote(interaction, target, {
      theme: restyledTheme(button),
      chain: button.chain,
    });
    if (!('file' in result)) {
      return interaction.followUp(errorReply(result.error ?? messages.quoteRestyleGone));
    }
    return interaction.editReply({
      // a prefix quote's note (in its content) is refreshed: kept while it still applies
      content: result.note && interaction.message.content ? `-# ${result.note}` : '',
      files: [result.file],
      attachments: [],
      components: result.components,
    });
  }
}
