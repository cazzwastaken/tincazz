import { Command } from '@sapphire/framework';
import type { ChatInputCommandInteraction } from 'discord.js';
import {
  createAiChatDeps,
  explainMessage,
  menuReplies,
  parseMessageRef,
} from '../../features/ai-chat/index.js';
import { serverOnly } from '../../features/install/index.js';
import { errorReply } from '../../features/ui/index.js';

/**
 * `/explain message:<link or ID>`: asks the AI about a message in this channel. A slash command
 * rather than a message context menu: Discord allows 15 of those per app, and each one crowds the
 * Apps menu of every message. It has no prefix form, so "@bot explain this code" is still a
 * question for the AI (only commands with a `messageRun` count as commands after a mention).
 */
export class ExplainCommand extends Command {
  public constructor(context: Command.LoaderContext) {
    super(context, {
      name: 'explain',
      description: 'Explain a message with AI (translates or shortens it first when needed)',
    });
  }

  public override registerApplicationCommands(registry: Command.Registry) {
    registry.registerChatInputCommand((builder) =>
      builder
        .setName(this.name)
        .setDescription(this.description)
        .setIntegrationTypes(...serverOnly.integrationTypes)
        .setContexts(...serverOnly.contexts)
        .addStringOption((option) =>
          option
            .setName('message')
            .setDescription('A message link (Copy Message Link) or ID from this channel')
            .setRequired(true)
            .setMaxLength(200),
        ),
    );
  }

  public override async chatInputRun(interaction: ChatInputCommandInteraction) {
    const ref = parseMessageRef(interaction.options.getString('message', true));
    const channelId = interaction.channelId;
    if (
      !ref ||
      (ref.guildId !== undefined && ref.guildId !== interaction.guildId) ||
      (ref.channelId !== undefined && ref.channelId !== channelId)
    ) {
      return interaction.reply(errorReply(menuReplies.badMessage));
    }
    const target = await interaction.channel?.messages.fetch(ref.messageId).catch(() => undefined);
    if (!target) return interaction.reply(errorReply(menuReplies.badMessage));
    return explainMessage(interaction, createAiChatDeps(this.container), target);
  }
}
