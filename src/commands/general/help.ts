import type { Args } from '@sapphire/framework';
import { Command } from '@sapphire/framework';
import type { ChatInputCommandInteraction, Message } from 'discord.js';
import { aiChatTakesMention } from '../../features/ai-chat/index.js';
import {
  type HelpPage,
  helpClaimsMention,
  helpPage,
  helpTopics,
  isHelpPage,
  mentionHelpRest,
  parseTopic,
  topicPages,
} from '../../features/help/index.js';
import { everywhere } from '../../features/install/index.js';
import { serverPrefix } from '../../features/settings/prefix.js';
import { cardReply } from '../../features/ui/index.js';

export class HelpCommand extends Command {
  public constructor(context: Command.LoaderContext) {
    super(context, { name: 'help', description: 'Find commands and learn how to use Tincazz' });
  }

  public override registerApplicationCommands(registry: Command.Registry) {
    registry.registerChatInputCommand((builder) =>
      builder
        .setName(this.name)
        .setDescription(this.description)
        .setIntegrationTypes(...everywhere.integrationTypes)
        .setContexts(...everywhere.contexts)
        .addStringOption((option) =>
          option
            .setName('topic')
            .setDescription('Open a topic directly')
            .addChoices(...topicPages.map((value) => ({ name: helpTopics[value].label, value }))),
        ),
    );
  }

  public override async chatInputRun(interaction: ChatInputCommandInteraction) {
    const topic = interaction.options.getString('topic');
    const page: HelpPage = topic !== null && isHelpPage(topic) ? topic : 'home';
    return interaction.reply(
      cardReply(helpPage(page, serverPrefix(interaction.guildId), interaction.user.id), {
        ephemeral: true,
      }),
    );
  }

  public override async messageRun(message: Message, args: Args) {
    // "@bot help me with this code" is a question for the AI, when AI chat is there to answer it.
    const botId = message.client.user?.id;
    const rest = botId === undefined ? undefined : mentionHelpRest(message.content, botId);
    if (
      rest !== undefined &&
      !helpClaimsMention(rest) &&
      aiChatTakesMention(this.container.aiChat, this.container.db, message)
    ) {
      return;
    }
    const topic = (await args.pickResult('string')).unwrapOr(undefined);
    return message.reply(
      cardReply(helpPage(parseTopic(topic), serverPrefix(message.guildId), message.author.id)),
    );
  }
}
