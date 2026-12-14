import { type Args, Command } from '@sapphire/framework';
import type { ChatInputCommandInteraction, Message } from 'discord.js';
import { mentionLeftToAiChat } from '../../features/ai-chat/index.js';
import {
  jailUsage,
  limits,
  parseSourceOnlyArgs,
  runPrefixTemplate,
  runSlashTemplate,
} from '../../features/imaging/index.js';
import { everywhere } from '../../features/install/index.js';

/** `/jail` and `?jail`: an avatar or image in greyscale behind steel bars. */
export class JailCommand extends Command {
  public constructor(context: Command.LoaderContext) {
    super(context, {
      name: 'jail',
      description: 'Put an avatar or image behind bars',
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
    return runSlashTemplate(interaction, () => ({ kind: 'jail' }));
  }

  public override async messageRun(message: Message, args: Args) {
    // Prefix commands need the bot in the server; DMs and the like have the slash commands. A
    // mention (`@Tincazz jail ...`) is left to AI chat when AI chat answers there.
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
      usage: jailUsage,
      parse: parseSourceOnlyArgs,
      build: () => ({ kind: 'jail' }),
    });
  }
}
