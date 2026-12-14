import { type Args, Command } from '@sapphire/framework';
import type { ChatInputCommandInteraction, Message } from 'discord.js';
import { mentionLeftToAiChat } from '../../features/ai-chat/index.js';
import {
  limits,
  parseNamedTemplateArgs,
  ripOp,
  ripUsage,
  runPrefixTemplate,
  runSlashTemplate,
  templateText,
} from '../../features/imaging/index.js';
import { everywhere } from '../../features/install/index.js';

/** `/rip` and `?rip`: an avatar or image on a headstone, with a name and an epitaph. */
export class RipCommand extends Command {
  public constructor(context: Command.LoaderContext) {
    super(context, {
      name: 'rip',
      description: 'Put an avatar or image on a headstone, with an epitaph',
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
          option.setName('user').setDescription('Who to bury (default: you)'),
        )
        .addStringOption((option) =>
          option
            .setName('epitaph')
            .setDescription('Last words on the stone')
            .setMaxLength(templateText.epitaph.chars),
        )
        .addStringOption((option) =>
          option
            .setName('name')
            .setDescription("The name on the stone (default: the user's name)")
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
    const epitaph = interaction.options.getString('epitaph') ?? '';
    return runSlashTemplate(interaction, (context) => ripOp(name, epitaph, context));
  }

  public override async messageRun(message: Message, args: Args) {
    // Prefix commands need the bot in the server; DMs and the like have the slash commands. A
    // mention (`@Tincazz rip ...`) is left to AI chat when AI chat answers there.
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
      usage: ripUsage,
      parse: parseNamedTemplateArgs,
      build: (parsed, context) => ripOp(parsed.name, parsed.text, context),
    });
  }
}
