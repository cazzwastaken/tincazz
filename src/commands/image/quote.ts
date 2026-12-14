import { type Args, Command } from '@sapphire/framework';
import {
  ApplicationCommandType,
  type ChatInputCommandInteraction,
  type GuildMember,
  type Message,
} from 'discord.js';
import { mentionLeftToAiChat } from '../../features/ai-chat/index.js';
import {
  canAttachFiles,
  commandPrefix,
  commandRemainder,
  invokerMember,
  limits,
  linkedMessage,
  messageSnapshot,
  messages,
  parseQuoteArgs,
  prefixContext,
  prefixImageError,
  prefixImageFailure,
  prefixImageUsage,
  produceQuoteImage,
  quoteUsage,
  repliedMessage,
  replyWithImage,
  writtenByPerson,
} from '../../features/imaging/index.js';
import { everywhere } from '../../features/install/index.js';

/** The name of the message context menu command (right-click a message > Apps). */
const quoteMessageMenu = 'Quote message';

/** Renders the poster of `target`, if a person wrote it. */
async function quoteOf(target: Message, viewer: GuildMember | null, userId: string) {
  if (!writtenByPerson(target)) return { error: messages.quoteNotPerson };
  const snapshot = await messageSnapshot(target, viewer, { avatarSize: 512 });
  return produceQuoteImage(snapshot, userId);
}

/**
 * Turns a real message into a mock inspirational quote: the replied-to message of `?quote`, a
 * link or ID (`?quote <link>`, `/quote message:`) or the "Quote message" context menu. Only the
 * message's text is used. There is deliberately no way to give free text: nothing can be put in
 * someone's mouth.
 */
export class QuoteCommand extends Command {
  public constructor(context: Command.LoaderContext) {
    super(context, {
      name: 'quote',
      description: "Turn a member's message into an inspirational quote",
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
            .setName('message')
            .setDescription('A message link, or the ID of a message in this channel')
            .setRequired(true),
        ),
    );
    registry.registerContextMenuCommand((builder) =>
      builder
        .setName(quoteMessageMenu)
        .setType(ApplicationCommandType.Message)
        .setIntegrationTypes(...everywhere.integrationTypes)
        .setContexts(...everywhere.contexts),
    );
  }

  public override async chatInputRun(interaction: ChatInputCommandInteraction) {
    await interaction.deferReply();
    return replyWithImage(interaction, async () => {
      const target = await linkedMessage(
        interaction,
        interaction.options.getString('message', true),
      );
      if (!target) return { error: messages.messageNotFound };
      const viewer = await invokerMember(interaction.guild, interaction.user.id);
      return quoteOf(target, viewer, interaction.user.id);
    });
  }

  public override async contextMenuRun(interaction: Command.ContextMenuCommandInteraction) {
    if (!interaction.isMessageContextMenuCommand()) return;
    await interaction.deferReply();
    return replyWithImage(interaction, async () => {
      // The target is a message the user is looking at, delivered with the interaction. discord.js
      // only knows its guild when the channel is cached (null in DMs and servers without the bot),
      // so refuse only a target known to be in another guild.
      const target = interaction.targetMessage;
      if (target.guildId && interaction.guildId && target.guildId !== interaction.guildId) {
        return { error: messages.messageNotFound };
      }
      const viewer = await invokerMember(interaction.guild, interaction.user.id);
      return quoteOf(target, viewer, interaction.user.id);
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
    const prefix = commandPrefix(this.container.client);
    if (!(await canAttachFiles(message))) {
      return message.reply(prefixImageError(messages.noAttachFiles));
    }

    const rest = commandRemainder(message.content, prefix, args.commandContext.commandName);
    const parsed = parseQuoteArgs(rest);
    if ('error' in parsed) return message.reply(prefixImageUsage(quoteUsage(prefix)));
    // A link wins over the replied-to message: it is what was typed. Without one, only a reply
    // is left; a reply whose message cannot be used (deleted, another channel, a forward) says
    // so instead of showing the usage.
    if (parsed.link === undefined && !message.reference?.messageId) {
      return message.reply(prefixImageUsage(quoteUsage(prefix)));
    }
    // `prefixContext` makes the author the invoker, so their read permissions (and the bot's)
    // are checked exactly as for `/quote`.
    const target =
      parsed.link === undefined
        ? await repliedMessage(message)
        : await linkedMessage(prefixContext(message), parsed.link);
    if (!target) return message.reply(prefixImageError(messages.messageNotFound));

    if ('sendTyping' in message.channel) {
      await message.channel.sendTyping().catch(() => undefined);
    }
    const result = await quoteOf(target, message.member, message.author.id);
    if ('file' in result) {
      return message.reply({ files: [result.file] });
    }
    return message.reply(prefixImageFailure(result, quoteUsage(prefix)));
  }
}
