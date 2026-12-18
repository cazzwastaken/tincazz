import { type Args, Command } from '@sapphire/framework';
import {
  ApplicationCommandType,
  type ChatInputCommandInteraction,
  LabelBuilder,
  type Message,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
} from 'discord.js';
import { mentionLeftToAiChat } from '../../features/ai-chat/index.js';
import {
  canAttachFiles,
  captionModalTextId,
  captionUsage,
  commandRemainder,
  encodeCaptionModalId,
  hasDirectSource,
  ImagingError,
  interactionInputs,
  interactionMentionNames,
  invokerMember,
  limits,
  linkedMessage,
  messageInputs,
  messageMentionNames,
  messageSnapshot,
  messages,
  parseImageTextArgs,
  prefixImageError,
  prefixImageFailure,
  prefixImageUsage,
  produceImage,
  produceMessageImage,
  repliedMessage,
  replyWithImage,
  sanitizeCaption,
  stashCaptionTarget,
} from '../../features/imaging/index.js';
import { everywhere } from '../../features/install/index.js';
import { serverPrefix } from '../../features/settings/prefix.js';
import { errorReply } from '../../features/ui/index.js';

/** The name of the message context menu command (right-click a message > Apps). */
const captionMessageMenu = 'Caption message';

/**
 * Sources, highest first: attachment, link, user, then a message (the replied-to message of
 * `?caption`, the `message` option of `/caption`, or the "Caption message" context menu, which
 * asks for the text in a modal). A message with text becomes a screenshot under the caption.
 */

export class CaptionCommand extends Command {
  public constructor(context: Command.LoaderContext) {
    super(context, {
      name: 'caption',
      description: 'Add a white caption bar above an image, GIF or message',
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
            .setName('text')
            .setDescription('The caption')
            .setRequired(true)
            .setMaxLength(limits.captionChars),
        )
        .addAttachmentOption((option) =>
          option.setName('image').setDescription('The image or GIF to use'),
        )
        .addStringOption((option) =>
          option.setName('url').setDescription('A Discord, Tenor or Giphy link'),
        )
        .addUserOption((option) => option.setName('user').setDescription("Use this user's avatar"))
        .addStringOption((option) =>
          option
            .setName('message')
            .setDescription('A message link or ID: text messages become a screenshot'),
        ),
    );
    registry.registerContextMenuCommand((builder) =>
      builder
        .setName(captionMessageMenu)
        .setType(ApplicationCommandType.Message)
        .setIntegrationTypes(...everywhere.integrationTypes)
        .setContexts(...everywhere.contexts),
    );
  }

  public override async chatInputRun(interaction: ChatInputCommandInteraction) {
    // Sanitise before deferring: a bad caption is answered privately and directly.
    const raw = interaction.options.getString('text', true);
    let text: string;
    try {
      text = sanitizeCaption(raw, interactionMentionNames(interaction, raw));
      if (text.length > limits.captionChars) throw new ImagingError(messages.captionTooLongChars);
    } catch (error) {
      if (error instanceof ImagingError) return interaction.reply(errorReply(error.message));
      throw error;
    }

    await interaction.deferReply();
    return replyWithImage(interaction, async () => {
      const op = { kind: 'caption', text } as const;
      const inputs = interactionInputs(interaction);
      const link = interaction.options.getString('message');
      if (hasDirectSource(inputs) || link === null) {
        return produceImage(inputs, op, interaction.user.id);
      }
      const target = await linkedMessage(interaction, link);
      if (!target) return { error: messages.messageNotFound };
      const viewer = await invokerMember(interaction.guild, interaction.user.id);
      return produceMessageImage(await messageSnapshot(target, viewer), op, interaction.user.id);
    });
  }

  /**
   * A context menu cannot take text, so it asks for the caption in a modal (no defer: a modal must
   * be the first response). The modal's ID carries the message; `caption-modal.ts` renders it.
   * Where the bot cannot fetch it again (DMs, servers without the bot, channels it cannot see),
   * the message as delivered with this interaction is stashed for this user's modal instead.
   */
  public override async contextMenuRun(interaction: Command.ContextMenuCommandInteraction) {
    if (!interaction.isMessageContextMenuCommand()) return;
    // A target without a guild ID is in a channel the bot has not cached.
    if (!interaction.inCachedGuild() || interaction.targetMessage.guildId === null) {
      // Such a target has no guild to fetch from, so the modal is not kept waiting, and no
      // channel could be named for any viewer.
      const snapshot = await messageSnapshot(interaction.targetMessage, null);
      stashCaptionTarget(interaction.user.id, interaction.targetId, snapshot);
    }
    const modal = new ModalBuilder()
      .setCustomId(encodeCaptionModalId(interaction.targetId))
      .setTitle('Caption message')
      .addLabelComponents(
        new LabelBuilder()
          .setLabel('Caption')
          .setTextInputComponent(
            new TextInputBuilder()
              .setCustomId(captionModalTextId)
              .setStyle(TextInputStyle.Short)
              .setRequired(true)
              .setMaxLength(limits.captionChars),
          ),
      );
    return interaction.showModal(modal);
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
    const prefix = serverPrefix(message.guildId);
    if (!(await canAttachFiles(message))) {
      return message.reply(prefixImageError(messages.noAttachFiles));
    }

    const rest = commandRemainder(message.content, prefix, args.commandContext.commandName);
    const parsed = parseImageTextArgs(rest);
    if (parsed.text.length === 0) {
      return message.reply(prefixImageUsage(captionUsage(prefix)));
    }

    let text: string;
    try {
      text = sanitizeCaption(parsed.text, messageMentionNames(message, message.member));
      if (text.length > limits.captionChars) throw new ImagingError(messages.captionTooLongChars);
    } catch (error) {
      if (error instanceof ImagingError) return message.reply(prefixImageError(error.message));
      throw error;
    }

    if ('sendTyping' in message.channel) {
      await message.channel.sendTyping().catch(() => undefined);
    }
    const op = { kind: 'caption', text } as const;
    const inputs = await messageInputs(
      message,
      parsed.url === undefined ? {} : { url: parsed.url },
      { reply: false },
    );
    const direct = hasDirectSource(inputs);
    const target = direct ? null : await repliedMessage(message);
    // A reply whose message cannot be used (deleted, another channel, a forward) is not "nothing
    // given": say so instead of showing the usage.
    if (!direct && !target && message.reference?.messageId) {
      return message.reply(prefixImageError(messages.messageNotFound));
    }
    const result = target
      ? await produceMessageImage(
          await messageSnapshot(target, message.member),
          op,
          message.author.id,
        )
      : await produceImage(inputs, op, message.author.id);
    if ('file' in result) {
      return message.reply({ files: [result.file] });
    }
    return message.reply(prefixImageFailure(result, captionUsage(prefix)));
  }
}
