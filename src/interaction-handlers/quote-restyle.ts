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
import { accents, card, cardReply, errorReply } from '../features/ui/index.js';

/** Errors saying the message itself can no longer be quoted (edited, or never could be). */
const unquotable = new Set<string>([
  messages.quoteNotPerson,
  messages.quoteNoText,
  messages.quoteTooLong,
]);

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
    try {
      await this.restyle(interaction, button);
    } catch (error) {
      await interaction.followUp(errorReply(messages.quoteRestyleFailed)).catch(() => undefined);
      throw error;
    }
  }

  private async restyle(interaction: ButtonInteraction, button: RestyleButton) {
    const target = await linkedMessage(interaction, `${button.channelId}-${button.messageId}`);
    if (!target) return this.retire(interaction, messages.quoteRestyleGone);
    const result = await produceQuote(interaction, target, {
      theme: restyledTheme(button),
      chain: button.chain,
    });
    if (!('file' in result)) {
      // the message can no longer be quoted at all: its buttons go too. Anything else (busy, a
      // timeout, too big) may work on another press, so the buttons stay.
      if (result.error === null || unquotable.has(result.error)) {
        return this.retire(interaction, result.error ?? messages.quoteRestyleGone);
      }
      return interaction.followUp(errorReply(result.error));
    }
    // `/quote` and the menu send their note privately; a prefix quote has it in small print
    const fromCommand = Boolean(interaction.message.interactionMetadata);
    await interaction.editReply({
      ...(fromCommand ? {} : { content: result.note ? `-# ${result.note}` : '' }),
      files: [result.file],
      attachments: [],
      components: result.components,
    });
    if (fromCommand && result.note) {
      await interaction.followUp(cardReply(card(accents.brand, result.note), { ephemeral: true }));
    }
  }

  /** Says privately why this quote cannot be restyled, and removes its now useless buttons. */
  private async retire(interaction: ButtonInteraction, message: string) {
    await interaction.editReply({ components: [] }).catch(() => undefined);
    return interaction.followUp(errorReply(message));
  }
}
