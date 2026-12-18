import { type Args, Command } from '@sapphire/framework';
import type { ChatInputCommandInteraction, Message } from 'discord.js';
import { mentionLeftToAiChat } from '../../features/ai-chat/index.js';
import {
  canAttachFiles,
  commandRemainder,
  ImagingError,
  interactionInputs,
  interactionMentionNames,
  limits,
  messageMentionNames,
  messages,
  motivateUsage,
  parseTopBottomArgs,
  prefixImageError,
  prefixImageFailure,
  prefixImageInputs,
  prefixImageUsage,
  produceImage,
  replyWithImage,
  sanitizeTopBottom,
} from '../../features/imaging/index.js';
import { everywhere } from '../../features/install/index.js';
import { serverPrefix } from '../../features/settings/prefix.js';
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
        )
        .addAttachmentOption((option) =>
          option.setName('image').setDescription('The image or GIF to use'),
        )
        .addStringOption((option) =>
          option.setName('url').setDescription('A Discord, Tenor or Giphy link'),
        )
        .addUserOption((option) => option.setName('user').setDescription("Use this user's avatar")),
    );
  }

  public override async chatInputRun(interaction: ChatInputCommandInteraction) {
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
  }

  public override async messageRun(message: Message, args: Args) {
    // Prefix commands need the bot in the server; DMs and the like have the slash commands. A
    // mention (`@Tincazz pet ...`) is left to AI chat when AI chat answers there.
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
    if (!(await canAttachFiles(message))) {
      return message.reply(prefixImageError(messages.noAttachFiles));
    }

    const prefix = serverPrefix(message.guildId);
    const parsed = parseTopBottomArgs(
      commandRemainder(message.content, prefix, args.commandContext.commandName),
      { requireTop: true },
    );
    if ('error' in parsed) return message.reply(prefixImageUsage(motivateUsage(prefix)));

    let text: { top: string; bottom: string };
    try {
      const names = messageMentionNames(message, message.member);
      text = sanitizeTopBottom(parsed, names, { requireTop: true });
    } catch (error) {
      if (error instanceof ImagingError) return message.reply(prefixImageError(error.message));
      throw error;
    }

    const inputs = await prefixImageInputs(
      message,
      parsed.url === undefined ? {} : { url: parsed.url },
    );
    if ('error' in inputs) return message.reply(prefixImageError(inputs.error));
    if ('sendTyping' in message.channel) {
      await message.channel.sendTyping().catch(() => undefined);
    }
    const result = await produceImage(inputs, { kind: 'motivate', ...text }, message.author.id);
    if ('file' in result) return message.reply({ files: [result.file] });
    return message.reply(prefixImageFailure(result, motivateUsage(prefix)));
  }
}
