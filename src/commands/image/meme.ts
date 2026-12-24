import { type Args, Command } from '@sapphire/framework';
import type { ChatInputCommandInteraction, Message } from 'discord.js';
import {
  addImageSourceOptions,
  ImagingError,
  imageCooldown,
  interactionInputs,
  interactionMentionNames,
  limits,
  memeUsage,
  messageMentionNames,
  parseTopBottomArgs,
  prefixImageInputs,
  produceImage,
  replyWithImage,
  sanitizeTopBottom,
} from '../../features/imaging/index.js';
import { runPrefixImage } from '../../features/imaging/prefix-command.js';
import { everywhere } from '../../features/install/index.js';
import { errorReply } from '../../features/ui/index.js';

/** `/meme` and `?meme`: classic outlined top and bottom text over an image or GIF. */
export class MemeCommand extends Command {
  public constructor(context: Command.LoaderContext) {
    super(context, {
      name: 'meme',
      description: 'Put classic top and bottom meme text on an image, GIF or avatar',
      cooldownDelay: limits.cooldownMs,
    });
  }

  public override registerApplicationCommands(registry: Command.Registry) {
    registry.registerChatInputCommand((builder) =>
      addImageSourceOptions(
        builder
          .setName(this.name)
          .setDescription(this.description)
          .setIntegrationTypes(...everywhere.integrationTypes)
          .setContexts(...everywhere.contexts)
          .addStringOption((option) =>
            option
              .setName('top')
              .setDescription('Text along the top')
              .setMaxLength(limits.captionChars),
          )
          .addStringOption((option) =>
            option
              .setName('bottom')
              .setDescription('Text along the bottom')
              .setMaxLength(limits.captionChars),
          ),
      ),
    );
  }

  public override async chatInputRun(interaction: ChatInputCommandInteraction) {
    return imageCooldown(this, interaction.user.id, async () => {
      // Sanitise before deferring: bad text is answered privately and directly.
      const top = interaction.options.getString('top') ?? '';
      const bottom = interaction.options.getString('bottom') ?? '';
      let text: { top: string; bottom: string };
      try {
        const names = interactionMentionNames(interaction, `${top}\n${bottom}`);
        text = sanitizeTopBottom({ top, bottom }, names);
      } catch (error) {
        if (error instanceof ImagingError) return interaction.reply(errorReply(error.message));
        throw error;
      }

      await interaction.deferReply();
      return replyWithImage(
        interaction,
        () =>
          produceImage(
            interactionInputs(interaction),
            { kind: 'meme', ...text },
            interaction.user.id,
          ),
        'Attach an image, paste a Discord, Tenor or Giphy link, or pick a user.',
      );
    });
  }

  public override async messageRun(message: Message, args: Args) {
    return runPrefixImage(message, args, {
      usage: memeUsage,
      parse: (rest) => {
        const parsed = parseTopBottomArgs(rest);
        if ('error' in parsed) return parsed;
        const text = sanitizeTopBottom(parsed, messageMentionNames(message, message.member));
        return { url: parsed.url, text };
      },
      inputs: (parsed) =>
        prefixImageInputs(message, parsed.url === undefined ? {} : { url: parsed.url }),
      produce: (parsed, inputs) =>
        produceImage(inputs, { kind: 'meme', ...parsed.text }, message.author.id),
    });
  }
}
