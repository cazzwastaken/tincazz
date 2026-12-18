import { type Args, Command } from '@sapphire/framework';
import { ApplicationCommandType, type ChatInputCommandInteraction, type Message } from 'discord.js';
import { mentionLeftToAiChat } from '../../features/ai-chat/index.js';
import {
  canAttachFiles,
  commandRemainder,
  gifUsage,
  hasDirectSource,
  interactionInputs,
  limits,
  messageInputs,
  messages,
  parseGifArgs,
  prefixImageError,
  prefixImageFailure,
  prefixImageUsage,
  produceImage,
  repliedMessage,
  replyData,
  replyWithImage,
} from '../../features/imaging/index.js';
import { everywhere } from '../../features/install/index.js';
import { serverPrefix } from '../../features/settings/prefix.js';

const operation = { kind: 'gif' } as const;

/** The name of the message context menu command (right-click a message > Apps). */
const gifMessageMenu = 'Convert to GIF';

export class GifCommand extends Command {
  public constructor(context: Command.LoaderContext) {
    super(context, {
      name: 'gif',
      description: 'Convert an image to a downloadable GIF',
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
        .addAttachmentOption((option) => option.setName('image').setDescription('Image to convert'))
        .addStringOption((option) =>
          option.setName('url').setDescription('A Discord, Tenor or Giphy link'),
        ),
    );
    registry.registerContextMenuCommand((builder) =>
      builder
        .setName(gifMessageMenu)
        .setType(ApplicationCommandType.Message)
        .setIntegrationTypes(...everywhere.integrationTypes)
        .setContexts(...everywhere.contexts),
    );
  }

  public override async chatInputRun(interaction: ChatInputCommandInteraction) {
    await interaction.deferReply();
    return replyWithImage(
      interaction,
      () => produceImage(interactionInputs(interaction), operation, interaction.user.id),
      'Attach an image or paste a Discord, Tenor or Giphy link.',
    );
  }

  public override async contextMenuRun(interaction: Command.ContextMenuCommandInteraction) {
    if (!interaction.isMessageContextMenuCommand()) return;
    await interaction.deferReply();
    return replyWithImage(interaction, async () => {
      // As for the other message menus: refuse only a target known to be in another guild.
      const target = interaction.targetMessage;
      if (target.guildId && interaction.guildId && target.guildId !== interaction.guildId) {
        return { error: messages.messageNotFound };
      }
      return produceImage({ reply: replyData(target) }, operation, interaction.user.id);
    });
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
    const parsed = parseGifArgs(
      commandRemainder(message.content, prefix, args.commandContext.commandName),
    );
    if ('error' in parsed) return message.reply(prefixImageUsage(gifUsage(prefix)));

    const inputs = await messageInputs(message, parsed, { reply: false });
    if (!hasDirectSource(inputs) && message.reference?.messageId) {
      const target = await repliedMessage(message);
      if (!target) return message.reply(prefixImageError(messages.messageNotFound));
      inputs.reply = replyData(target);
    }
    if ('sendTyping' in message.channel) {
      await message.channel.sendTyping().catch(() => undefined);
    }
    const result = await produceImage(inputs, operation, message.author.id);
    if ('file' in result) return message.reply({ files: [result.file] });
    return message.reply(prefixImageFailure(result, gifUsage(prefix)));
  }
}
