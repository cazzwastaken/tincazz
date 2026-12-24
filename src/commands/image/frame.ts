import { type Args, Command } from '@sapphire/framework';
import type { ChatInputCommandInteraction, Message } from 'discord.js';
import {
  addAvatarSourceOptions,
  frameLabels,
  frameStyles,
  frameUsage,
  imageCooldown,
  isFrameStyle,
  limits,
  parseFrameArgs,
  runPrefixTemplate,
  runSlashTemplate,
  templateText,
} from '../../features/imaging/index.js';
import { prefixImageGuard } from '../../features/imaging/prefix-command.js';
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
      addAvatarSourceOptions(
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
          ),
      ),
    );
  }

  public override async chatInputRun(interaction: ChatInputCommandInteraction) {
    return imageCooldown(this, interaction.user.id, async () => {
      const style = interaction.options.getString('style', true);
      if (!isFrameStyle(style)) return interaction.reply(errorReply('Pick a frame from the list.'));
      const caption = interaction.options.getString('caption') ?? '';
      return runSlashTemplate(interaction, (context) => ({
        kind: 'frame',
        style,
        caption: context.text(caption, 'caption'),
      }));
    });
  }

  public override async messageRun(message: Message, args: Args) {
    return imageCooldown(this, message.author.id, async () => {
      if (!prefixImageGuard(message, args)) return;
      return runPrefixTemplate(message, args.commandContext.commandName, {
        usage: frameUsage,
        parse: parseFrameArgs,
        build: (parsed, context) => ({
          kind: 'frame',
          style: parsed.style,
          caption: context.text(parsed.caption, 'caption'),
        }),
      });
    });
  }
}
