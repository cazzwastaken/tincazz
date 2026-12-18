import { type Args, Command } from '@sapphire/framework';
import { ApplicationCommandType, type ChatInputCommandInteraction, type Message } from 'discord.js';
import { mentionLeftToAiChat } from '../../features/ai-chat/index.js';
import {
  attachmentData,
  canAttachFiles,
  commandRemainder,
  limits,
  linkedMessage,
  messages,
  parseImageTextArgs,
  parseMessageLink,
  prefixImageError,
  produceGreentextImage,
  repliedMessage,
  replyWithImage,
} from '../../features/imaging/index.js';
import { everywhere } from '../../features/install/index.js';
import { serverPrefix } from '../../features/settings/prefix.js';

export class GreentextCommand extends Command {
  public constructor(context: Command.LoaderContext) {
    super(context, {
      name: 'greentext',
      aliases: ['gt'],
      description: 'Turn text and an image into an anonymous greentext GIF',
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
            .setDescription('Your greentext (defaults to the selected message text)')
            .setMaxLength(limits.messageChars),
        )
        .addAttachmentOption((option) =>
          option
            .setName('image')
            .setDescription('Upload an image or GIF instead of using an avatar'),
        )
        .addStringOption((option) =>
          option.setName('link').setDescription('A Discord, Tenor or Giphy image link'),
        )
        .addStringOption((option) =>
          option.setName('message').setDescription('A link or ID for a message in this channel'),
        ),
    );
    registry.registerContextMenuCommand((builder) =>
      builder
        .setName('Greentext message')
        .setType(ApplicationCommandType.Message)
        .setIntegrationTypes(...everywhere.integrationTypes)
        .setContexts(...everywhere.contexts),
    );
  }

  public override async chatInputRun(interaction: ChatInputCommandInteraction) {
    await interaction.deferReply();
    return replyWithImage(interaction, async () => {
      const reference = interaction.options.getString('message');
      let target: Message | null = null;
      if (reference) {
        const link = parseMessageLink(reference);
        // A public image reply must not carry the contents of a different channel into this one.
        if (!link || (link.channelId && link.channelId !== interaction.channelId)) {
          return { error: messages.messageNotFound };
        }
        target = await linkedMessage(interaction, reference);
        if (!target) return { error: messages.messageNotFound };
      }
      const image = interaction.options.getAttachment('image');
      return produceGreentextImage(interaction.user, {
        member: interaction.member,
        source: {
          attachment: image ? attachmentData(image) : undefined,
          url: interaction.options.getString('link')?.trim(),
        },
        text: interaction.options.getString('text'),
        target,
      });
    });
  }

  public override async contextMenuRun(interaction: Command.ContextMenuCommandInteraction) {
    if (!interaction.isMessageContextMenuCommand()) return;
    await interaction.deferReply();
    return replyWithImage(interaction, async () => {
      const target = interaction.targetMessage;
      // Resolved messages from User Install may have no cached guild, but still have a channel ID.
      if (target.channelId !== interaction.channelId) {
        return { error: messages.messageNotFound };
      }
      return produceGreentextImage(interaction.user, {
        member: interaction.member,
        source: {},
        target,
      });
    });
  }

  public override async messageRun(message: Message, args: Args) {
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
    const { text, url } = parseImageTextArgs(
      commandRemainder(message.content, prefix, args.commandContext.commandName),
    );
    const image =
      message.attachments.find((attachment) => attachment.contentType?.startsWith('image/')) ??
      message.attachments.find((attachment) => attachment.contentType === null) ??
      message.attachments.first();
    let target: Message | null = null;
    if (message.reference?.messageId && (!text || !(image || url))) {
      target = await repliedMessage(message);
      if (!target) return message.reply(prefixImageError(messages.messageNotFound));
    }
    await message.channel.sendTyping().catch(() => undefined);
    const result = await produceGreentextImage(message.author, {
      member: message.member,
      source: { attachment: image ? attachmentData(image) : undefined, url },
      text,
      target,
    });
    if ('file' in result) return message.reply({ files: [result.file] });
    return message.reply(prefixImageError(result.error ?? messages.greentextNoText));
  }
}
