import { type Args, Command } from '@sapphire/framework';
import type { ChatInputCommandInteraction, Message } from 'discord.js';
import { mentionLeftToAiChat } from '../../features/ai-chat/index.js';
import {
  frameLabels,
  frameStyles,
  frameUsage,
  isFrameStyle,
  limits,
  parseFrameArgs,
  runPrefixTemplate,
  runSlashTemplate,
  templateText,
} from '../../features/imaging/index.js';
import { everywhere } from '../../features/install/index.js';
import { errorReply } from '../../features/ui/index.js';

/**
 * `/frame` and `?frame <style>`: an avatar or image as a painting in a gilded frame, a polaroid
 * pinned to a cork board, or on a retro TV, with an optional caption.
 */
export class FrameCommand extends Command {
  public constructor(context: Command.LoaderContext) {
    super(context, {
      name: 'frame',
      description: 'Frame an avatar or image: museum painting, polaroid or retro TV',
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
        .addStringOption((option) =>
          option
            .setName('style')
            .setDescription('The frame')
            .setRequired(true)
            .addChoices(
              ...frameStyles.map((style) => ({ name: frameLabels[style], value: style })),
            ),
        )
        .addStringOption((option) =>
          option
            .setName('caption')
            .setDescription('The painting title, polaroid note or TV subtitle')
            .setMaxLength(templateText.caption.chars),
        )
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
    const style = interaction.options.getString('style', true);
    if (!isFrameStyle(style)) return interaction.reply(errorReply('Pick a frame from the list.'));
    const caption = interaction.options.getString('caption') ?? '';
    return runSlashTemplate(interaction, (context) => ({
      kind: 'frame',
      style,
      caption: context.text(caption, 'caption'),
    }));
  }

  public override async messageRun(message: Message, args: Args) {
    // Prefix commands need the bot in the server; DMs and the like have the slash commands. A
    // mention (`@Tincazz frame ...`) is left to AI chat when AI chat answers there.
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
      usage: frameUsage,
      parse: parseFrameArgs,
      build: (parsed, context) => ({
        kind: 'frame',
        style: parsed.style,
        caption: context.text(parsed.caption, 'caption'),
      }),
    });
  }
}
