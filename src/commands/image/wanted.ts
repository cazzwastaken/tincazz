import { type Args, Command } from '@sapphire/framework';
import type { ChatInputCommandInteraction, Message } from 'discord.js';
import { mentionLeftToAiChat } from '../../features/ai-chat/index.js';
import {
  limits,
  parseNamedTemplateArgs,
  runPrefixTemplate,
  runSlashTemplate,
  templateText,
  wantedOp,
  wantedUsage,
} from '../../features/imaging/index.js';
import { everywhere } from '../../features/install/index.js';

/** `/wanted` and `?wanted`: a parchment WANTED poster of an avatar or image, with a bounty. */
export class WantedCommand extends Command {
  public constructor(context: Command.LoaderContext) {
    super(context, {
      name: 'wanted',
      description: 'Put an avatar or image on a WANTED poster with a bounty',
      cooldownDelay: limits.cooldownMs,
    });
  }

  public override registerApplicationCommands(registry: Command.Registry) {
    registry.registerChatInputCommand((builder) =>
      builder
        .setName(this.name)
        .setDescription(this.description)
        .setIntegrationTypes(...everywhere.integrationTypes)
        .setContexts(...everywhere.contexts)
        .addUserOption((option) =>
          option.setName('user').setDescription('Who is wanted (default: you)'),
        )
        .addStringOption((option) =>
          option
            .setName('reward')
            .setDescription('The reward, e.g. 5000 or 3 cookies (default: their bounty)')
            .setMaxLength(templateText.reward.chars),
        )
        .addStringOption((option) =>
          option
            .setName('name')
            .setDescription("The name on the poster (default: the user's name)")
            .setMaxLength(templateText.name.chars),
        )
        .addAttachmentOption((option) =>
          option.setName('image').setDescription('Use an image or GIF instead'),
        )
        .addStringOption((option) =>
          option.setName('url').setDescription('A Discord, Tenor or Giphy link'),
        ),
    );
  }

  public override async chatInputRun(interaction: ChatInputCommandInteraction) {
    const name = interaction.options.getString('name') ?? '';
    const reward = interaction.options.getString('reward') ?? '';
    return runSlashTemplate(interaction, (context) => wantedOp(name, reward, context));
  }

  public override async messageRun(message: Message, args: Args) {
    // Prefix commands need the bot in the server; DMs and the like have the slash commands. A
    // mention (`@Tincazz wanted ...`) is left to AI chat when AI chat answers there.
    if (!message.inGuild()) return;
    if (
      mentionLeftToAiChat(
        this.container.aiChat,
        this.container.db,
        message,
        args.commandContext.prefix,
      )
    ) {
      return;
    }
    return runPrefixTemplate(message, args.commandContext.commandName, {
      usage: wantedUsage,
      parse: parseNamedTemplateArgs,
      build: (parsed, context) => wantedOp(parsed.name, parsed.text, context),
    });
  }
}
