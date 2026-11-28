import { container } from '@sapphire/framework';
import type {
  ButtonInteraction,
  ChatInputCommandInteraction,
  ContainerBuilder,
  Message,
} from 'discord.js';
import { type CardReply, play } from '../animation/index.js';
import { cardReply } from '../ui/index.js';
import type { SpinMessages } from './spin.js';

/** Shows this spin on its own message so another wager can use the same buttons immediately. */
export async function showSpin(
  interaction: ButtonInteraction | ChatInputCommandInteraction,
  messages: SpinMessages,
  frames: readonly ContainerBuilder[],
): Promise<void> {
  let shown: Message | undefined;
  const first = async (reply: CardReply) => {
    const { resource } = await interaction.reply({ ...reply, withResponse: true });
    shown = resource?.message ?? undefined;
  };
  await play(
    {
      first,
      next: (reply) => interaction.editReply(reply),
      fallback: async (reply) => {
        try {
          if (interaction.replied || interaction.deferred) {
            shown = await interaction.followUp(reply);
          } else {
            await first(reply);
          }
        } catch (error) {
          if (!interaction.isButton()) throw error;
          // A spent interaction token cannot deliver the wager. Reply using the bot's credentials.
          shown = await interaction.message.reply({
            ...reply,
            failIfNotExists: false,
            allowedMentions: { parse: [], repliedUser: false },
          });
        }
      },
    },
    frames,
    messages.card,
    { channelId: interaction.channelId },
  );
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
        `gamba: could not send the announcement for ${userId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
