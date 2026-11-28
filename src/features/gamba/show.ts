import { container } from '@sapphire/framework';
import type { ButtonInteraction, ChatInputCommandInteraction, Message } from 'discord.js';
import type { CardReply } from '../animation/index.js';
import { cardReply } from '../ui/index.js';
import type { SpinMessages } from './spin.js';

type SpinInteraction = ButtonInteraction | ChatInputCommandInteraction;

const describe = (error: unknown) => (error instanceof Error ? error.message : String(error));

async function replyWithCard(
  interaction: SpinInteraction,
  reply: CardReply,
): Promise<Message | undefined> {
  const { resource } = await interaction.reply({ ...reply, withResponse: true });
  return resource?.message ?? undefined;
}

/**
 * Posts the settled card. The wager has already moved coins, so a failed reply is delivered by
 * other means. Returns the posted message, when Discord gives it.
 */
async function deliver(
  interaction: SpinInteraction,
  reply: CardReply,
): Promise<Message | undefined> {
  try {
    return await replyWithCard(interaction, reply);
  } catch (error) {
    container.logger.error(
      `gamba: could not show the card, using the fallback: ${describe(error)}`,
    );
  }
  try {
    if (interaction.replied || interaction.deferred) {
      return await interaction.followUp(reply);
    }
    return await replyWithCard(interaction, reply);
  } catch (error) {
    if (!interaction.isButton()) throw error;
    // A spent interaction token cannot deliver the wager. Reply using the bot's credentials.
    return interaction.message.reply({
      ...reply,
      failIfNotExists: false,
      allowedMentions: { parse: [], repliedUser: false },
    });
  }
}

/** Shows this spin on its own message so another wager can use the same buttons immediately. */
export async function showSpin(
  interaction: SpinInteraction,
  messages: SpinMessages,
): Promise<void> {
  const shown = await deliver(interaction, cardReply(messages.card));
  if (messages.announcement) {
    const userId = interaction.user.id;
    try {
      const announcement = {
        ...cardReply(messages.announcement),
        allowedMentions: { users: [userId] },
      };
      if (shown) {
        await shown.reply(announcement);
      } else {
        await interaction.followUp(announcement);
      }
    } catch (error) {
      container.logger.error(
        `gamba: could not send the announcement for ${userId}: ${describe(error)}`,
      );
    }
  }
}
