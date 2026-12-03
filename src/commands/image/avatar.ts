import { type Args, Command, CommandOptionsRunTypeEnum } from '@sapphire/framework';
import {
  ApplicationCommandType,
  type ChatInputCommandInteraction,
  InteractionContextType,
  type Message,
} from 'discord.js';
import {
  authorStillAvatar,
  avatarUrl,
  avatarUsage,
  canAttachFiles,
  commandPrefix,
  commandRemainder,
  limits,
  messages,
  parseAvatarArgs,
  produceAvatarImage,
  repliedMessage,
  replyWithImage,
  stillAvatarById,
} from '../../features/imaging/index.js';

/** The name of the user context menu command (right-click a user > Apps). */
const avatarMenu = 'Avatar';

/** Sends a user's avatar as a still GIF, so it can be saved. */
export class AvatarCommand extends Command {
  public constructor(context: Command.LoaderContext) {
    super(context, {
      name: 'avatar',
      description: "Get a user's avatar as a GIF you can save",
      aliases: ['av'],
      runIn: CommandOptionsRunTypeEnum.GuildAny,
      cooldownDelay: limits.cooldownMs,
    });
  }

  public override registerApplicationCommands(registry: Command.Registry) {
    registry.registerChatInputCommand((builder) =>
      builder
        .setName(this.name)
        .setDescription(this.description)
        .setContexts(InteractionContextType.Guild)
        .addUserOption((option) =>
          option.setName('user').setDescription('Whose avatar (default: you)'),
        ),
    );
    registry.registerContextMenuCommand((builder) =>
      builder
        .setName(avatarMenu)
        .setType(ApplicationCommandType.User)
        .setContexts(InteractionContextType.Guild),
    );
  }

  public override async chatInputRun(interaction: ChatInputCommandInteraction) {
    const user = interaction.options.getUser('user');
    const url = avatarUrl(
      user ?? interaction.user,
      user ? interaction.options.getMember('user') : interaction.member,
      { still: true },
    );
    await interaction.deferReply();
    return replyWithImage(interaction, () => produceAvatarImage(url, interaction.user.id));
  }

  public override async contextMenuRun(interaction: Command.ContextMenuCommandInteraction) {
    if (!interaction.isUserContextMenuCommand()) return;
    const url = avatarUrl(interaction.targetUser, interaction.targetMember, { still: true });
    await interaction.deferReply();
    return replyWithImage(interaction, () => produceAvatarImage(url, interaction.user.id));
  }

  public override async messageRun(message: Message, args: Args) {
    if (!(await canAttachFiles(message))) return message.reply(messages.noAttachFiles);

    const prefix = commandPrefix(this.container.client);
    const parsed = parseAvatarArgs(
      commandRemainder(message.content, prefix, args.commandContext.commandName),
    );
    if ('error' in parsed) return message.reply(avatarUsage(prefix));

    // A named user wins over a reply; with neither, it is the caller's own avatar.
    let url: string;
    if (parsed.userId !== undefined) {
      const found = await stillAvatarById(message, parsed.userId);
      if (!found) return message.reply(messages.userNotFound);
      url = found;
    } else if (message.reference?.messageId) {
      const target = await repliedMessage(message);
      if (!target) return message.reply(messages.messageNotFound);
      url = await authorStillAvatar(target);
    } else {
      url = await authorStillAvatar(message);
    }

    if ('sendTyping' in message.channel) {
      await message.channel.sendTyping().catch(() => undefined);
    }
    const result = await produceAvatarImage(url, message.author.id);
    return message.reply(
      'file' in result ? { files: [result.file] } : (result.error ?? avatarUsage(prefix)),
    );
  }
}
