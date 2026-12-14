import { type Args, Command } from '@sapphire/framework';
import type { ChatInputCommandInteraction, Message } from 'discord.js';
import { mentionLeftToAiChat } from '../../features/ai-chat/index.js';
import {
  limits,
  parseSourceOnlyArgs,
  runPrefixTemplate,
  runSlashTemplate,
  triggeredUsage,
} from '../../features/imaging/index.js';
import { everywhere } from '../../features/install/index.js';

/** `/triggered` and `?triggered`: a shaking, red-tinted "TRIGGERED" GIF of an avatar or image. */
export class TriggeredCommand extends Command {
  public constructor(context: Command.LoaderContext) {
    super(context, {
      name: 'triggered',
      description: 'Make a shaking TRIGGERED GIF of an avatar or image',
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
          option.setName('user').setDescription('Whose avatar (default: you)'),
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
    return runSlashTemplate(interaction, () => ({ kind: 'triggered' }));
  }

  public override async messageRun(message: Message, args: Args) {
    // Prefix commands need the bot in the server; DMs and the like have the slash commands. A
    // mention (`@Tincazz triggered ...`) is left to AI chat when AI chat answers there.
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
      usage: triggeredUsage,
      parse: parseSourceOnlyArgs,
      build: () => ({ kind: 'triggered' }),
    });
  }
}
