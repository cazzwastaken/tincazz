import { container } from '@sapphire/framework';
import type { ButtonInteraction, ChatInputCommandInteraction, Message } from 'discord.js';
import type { CardReply } from '../animation/index.js';
import { cardReply } from '../ui/index.js';
import type { SpinMessages } from './spin.js';

const describe = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * Sends the triple announcement, pinging only the player, once the jackpot role is settled. A
 * failure is only logged.
 */
async function announce(
  userId: string,
  messages: SpinMessages,
  send: (announcement: CardReply & { allowedMentions: { users: string[] } }) => Promise<unknown>,
): Promise<void> {
  if (!messages.announcement) return;
  try {
    const announcement = await messages.announcement();
    await send({ ...cardReply(announcement), allowedMentions: { users: [userId] } });
  } catch (error) {
    container.logger.error(
      `gamba: could not send the announcement for ${userId}: ${describe(error)}`,
    );
  }
}

/**
 * Replies to the command with the settled card, retrying once because the wager has already moved
 * coins. Returns the posted message, when Discord gives it.
 */
async function postCard(
  interaction: ChatInputCommandInteraction,
  reply: CardReply,
): Promise<Message | undefined> {
  const post = async () => {
    const { resource } = await interaction.reply({ ...reply, withResponse: true });
    return resource?.message ?? undefined;
  };
  try {
    return await post();
  } catch (error) {
    container.logger.error(`gamba: could not show the card, retrying: ${describe(error)}`);
    return post();
  }
}

/**
 * Puts the settled card on the pressed message and returns the message showing it. The wager has
 * already moved coins, so a failed update falls back to the bot's credentials: an edit of the same
 * card, and only if that fails too (the card may be deleted) a new message in the channel.
 */
async function updateCard(interaction: ButtonInteraction, reply: CardReply): Promise<Message> {
  try {
    await interaction.update(reply);
    return interaction.message;
  } catch (error) {
    container.logger.error(`gamba: could not update the card, editing it: ${describe(error)}`);
  }
  try {
    await interaction.message.edit(reply);
    return interaction.message;
  } catch (error) {
    container.logger.error(`gamba: could not edit the card, posting it: ${describe(error)}`);
  }
  try {
    return await interaction.message.reply({
      ...reply,
      failIfNotExists: false,
      allowedMentions: { parse: [], repliedUser: false },
    });
  } catch (error) {
    container.logger.error(
      `gamba: could not deliver the settled spin to ${interaction.user.id}: ${describe(error)}`,
    );
    throw error;
  }
}

/** Shows a `/gamba` spin on a new card. */
export async function showSpin(
  interaction: ChatInputCommandInteraction,
  messages: SpinMessages,
): Promise<void> {
  const shown = await postCard(interaction, cardReply(messages.card));
  await announce(interaction.user.id, messages, async (announcement) => {
    if (shown) {
      await shown.reply(announcement);
    } else {
      await interaction.followUp(announcement);
    }
  });
}

/**
 * Shows a button spin on the card that was pressed. Presses are not queued or locked, so each one
 * can be settled and sent while earlier updates are still pending.
 */
export async function showButtonSpin(
  interaction: ButtonInteraction,
  messages: SpinMessages,
): Promise<void> {
  const shown = await updateCard(interaction, cardReply(messages.card));
  await announce(interaction.user.id, messages, (announcement) => shown.reply(announcement));
}
