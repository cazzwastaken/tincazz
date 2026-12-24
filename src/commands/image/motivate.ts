import { type Args, Command } from '@sapphire/framework';
import type { ChatInputCommandInteraction, Message } from 'discord.js';
import {
  addImageSourceOptions,
  ImagingError,
  imageCooldown,
  interactionInputs,
  interactionMentionNames,
  limits,
  messageMentionNames,
  motivateUsage,
  parseTopBottomArgs,
  prefixImageInputs,
  produceImage,
  replyWithImage,
  sanitizeTopBottom,
} from '../../features/imaging/index.js';
import { runPrefixImage } from '../../features/imaging/prefix-command.js';
import { everywhere } from '../../features/install/index.js';
import { errorReply } from '../../features/ui/index.js';

/** `/motivate` and `?motivate`: a demotivational poster with a title and an optional line. */
export class MotivateCommand extends Command {
  public constructor(context: Command.LoaderContext) {
    super(context, {
      name: 'motivate',
      description: 'Make a demotivational poster from an image, GIF or avatar',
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
              .setDescription('The big title')
              .setRequired(true)
              .setMaxLength(limits.captionChars),
          )
          .addStringOption((option) =>
            option
              .setName('bottom')
              .setDescription('A smaller line under the title')
              .setMaxLength(limits.captionChars),
          ),
      ),
    );
  }

  public override async chatInputRun(interaction: ChatInputCommandInteraction) {
    return imageCooldown(this, interaction.user.id, async () => {
      // Sanitise before deferring: bad text is answered privately and directly.
      const top = interaction.options.getString('top', true);
      const bottom = interaction.options.getString('bottom') ?? '';
      let text: { top: string; bottom: string };
      try {
        const names = interactionMentionNames(interaction, `${top}\n${bottom}`);
        text = sanitizeTopBottom({ top, bottom }, names, { requireTop: true });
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
            { kind: 'motivate', ...text },
            interaction.user.id,
          ),
        'Attach an image, paste a Discord, Tenor or Giphy link, or pick a user.',
      );
    });
  }

  public override async messageRun(message: Message, args: Args) {
    return runPrefixImage(message, args, {
      usage: motivateUsage,
      parse: (rest) => {
        const parsed = parseTopBottomArgs(rest, { requireTop: true });
        if ('error' in parsed) return parsed;
        const names = messageMentionNames(message, message.member);
        return { url: parsed.url, text: sanitizeTopBottom(parsed, names, { requireTop: true }) };
      },
      inputs: (parsed) =>
        prefixImageInputs(message, parsed.url === undefined ? {} : { url: parsed.url }),
      produce: (parsed, inputs) =>
        produceImage(inputs, { kind: 'motivate', ...parsed.text }, message.author.id),
    });
  }
}
