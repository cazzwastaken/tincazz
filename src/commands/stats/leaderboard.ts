import { type Args, Command } from '@sapphire/framework';
import type { ChatInputCommandInteraction, Message } from 'discord.js';
import { serverOnly } from '../../features/install/index.js';
import {
  categoryLabels,
  isLeaderboardCategory,
  leaderboardCategories,
  parseLeaderboardCategory,
  renderLeaderboard,
  unknownBoard,
} from '../../features/stats/index.js';
import { cardReply, messageErrorReply } from '../../features/ui/index.js';

export class LeaderboardCommand extends Command {
  public constructor(context: Command.LoaderContext) {
    super(context, {
      name: 'leaderboard',
      description: 'Shows the top players',
      aliases: ['lb', 'top'],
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
            .setName('category')
            .setDescription('Which board to show (default: coins)')
            .addChoices(
              ...leaderboardCategories.map((value) => ({
                name: categoryLabels[value],
                value,
              })),
            ),
        ),
    );
  }

  public override async messageRun(message: Message, args: Args) {
    // Boards are per guild, so there is nothing to show in a DM.
    if (!message.guildId) return;
    const word = args.finished ? undefined : await args.pick('string');
    const category = word === undefined ? 'coins' : parseLeaderboardCategory(word);
    if (category === undefined) {
      return message.reply(messageErrorReply(unknownBoard));
    }
    return message.reply(
      cardReply(
        renderLeaderboard(this.container.db, message.guildId, message.author.id, category, 0),
      ),
    );
  }

  public override async chatInputRun(interaction: ChatInputCommandInteraction) {
    const option = interaction.options.getString('category');
    const category = option !== null && isLeaderboardCategory(option) ? option : 'coins';
    return interaction.reply(
      cardReply(
        renderLeaderboard(
          this.container.db,
          interaction.guildId as string,
          interaction.user.id,
          category,
          0,
        ),
      ),
    );
  }
}
