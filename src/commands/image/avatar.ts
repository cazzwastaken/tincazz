import { type Args, Command } from '@sapphire/framework';
import { ApplicationCommandType, type ChatInputCommandInteraction, type Message } from 'discord.js';
import { mentionLeftToAiChat } from '../../features/ai-chat/index.js';
import {
  authorAvatar,
  avatarById,
  avatarUrl,
  avatarUsage,
  canAttachFiles,
  commandRemainder,
  limits,
  messages,
  parseAvatarArgs,
  prefixImageError,
  prefixImageFailure,
  prefixImageUsage,
  produceAvatarImage,
  repliedMessage,
  replyWithImage,
} from '../../features/imaging/index.js';
import { everywhere } from '../../features/install/index.js';
import { serverPrefix } from '../../features/settings/prefix.js';

/** The name of the user context menu command (right-click a user > Apps). */
const avatarMenu = 'Avatar';

/** Sends a user's avatar as a GIF, so it can be saved. */
export class AvatarCommand extends Command {
  public constructor(context: Command.LoaderContext) {
    super(context, {
      name: 'avatar',
      description: "Get a user's avatar as a GIF you can save",
      aliases: ['av'],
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
          option.setName('user').setDescription('Whose avatar (default: you)'),
        ),
    );
    registry.registerContextMenuCommand((builder) =>
      builder
        .setName(avatarMenu)
        .setType(ApplicationCommandType.User)
        .setIntegrationTypes(...everywhere.integrationTypes)
        .setContexts(...everywhere.contexts),
    );
  }

  public override async chatInputRun(interaction: ChatInputCommandInteraction) {
    const user = interaction.options.getUser('user');
    const url = avatarUrl(
      user ?? interaction.user,
      user ? interaction.options.getMember('user') : interaction.member,
    );
    await interaction.deferReply();
    return replyWithImage(interaction, () => produceAvatarImage(url, interaction.user.id));
  }

  public override async contextMenuRun(interaction: Command.ContextMenuCommandInteraction) {
    if (!interaction.isUserContextMenuCommand()) return;
    const url = avatarUrl(interaction.targetUser, interaction.targetMember);
    await interaction.deferReply();
    return replyWithImage(interaction, () => produceAvatarImage(url, interaction.user.id));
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
    const parsed = parseAvatarArgs(
      commandRemainder(message.content, prefix, args.commandContext.commandName),
    );
    if ('error' in parsed) return message.reply(prefixImageUsage(avatarUsage(prefix)));

    // A named user wins over a reply; with neither, it is the caller's own avatar.
    let url: string;
    if (parsed.userId !== undefined) {
      const found = await avatarById(message, parsed.userId);
      if (!found) return message.reply(prefixImageError(messages.userNotFound));
      url = found;
    } else if (message.reference?.messageId) {
      const target = await repliedMessage(message);
      if (!target) return message.reply(prefixImageError(messages.messageNotFound));
      url = await authorAvatar(target);
    } else {
      url = await authorAvatar(message);
    }

    if ('sendTyping' in message.channel) {
      await message.channel.sendTyping().catch(() => undefined);
    }
    const result = await produceAvatarImage(url, message.author.id);
    if ('file' in result) return message.reply({ files: [result.file] });
    return message.reply(prefixImageFailure(result, avatarUsage(prefix)));
  }
}
