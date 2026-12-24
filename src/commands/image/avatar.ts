import { type Args, Command } from '@sapphire/framework';
import { ApplicationCommandType, type ChatInputCommandInteraction, type Message } from 'discord.js';
import {
  addAvatarUserOption,
  authorAvatar,
  avatarById,
  avatarUrl,
  avatarUsage,
  imageCooldown,
  limits,
  messages,
  parseAvatarArgs,
  produceAvatarImage,
  repliedMessage,
  replyWithImage,
} from '../../features/imaging/index.js';
import { runPrefixImage } from '../../features/imaging/prefix-command.js';
import { everywhere } from '../../features/install/index.js';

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
      addAvatarUserOption(
        builder
          .setName(this.name)
          .setDescription(this.description)
          .setIntegrationTypes(...everywhere.integrationTypes)
          .setContexts(...everywhere.contexts),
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
    return imageCooldown(this, interaction.user.id, async () => {
      const user = interaction.options.getUser('user');
      const url = avatarUrl(
        user ?? interaction.user,
        user ? interaction.options.getMember('user') : interaction.member,
      );
      await interaction.deferReply();
      return replyWithImage(interaction, () => produceAvatarImage(url, interaction.user.id));
    });
  }

  public override async contextMenuRun(interaction: Command.ContextMenuCommandInteraction) {
    return imageCooldown(this, interaction.user.id, async () => {
      if (!interaction.isUserContextMenuCommand()) return;
      const url = avatarUrl(interaction.targetUser, interaction.targetMember);
      await interaction.deferReply();
      return replyWithImage(interaction, () => produceAvatarImage(url, interaction.user.id));
    });
  }

  public override async messageRun(message: Message, args: Args) {
    return runPrefixImage(message, args, {
      usage: avatarUsage,
      parse: parseAvatarArgs,
      // A named user wins over a reply; with neither, it is the caller's own avatar.
      inputs: async (parsed): Promise<{ url: string } | { error: string }> => {
        if (parsed.userId !== undefined) {
          const found = await avatarById(message, parsed.userId);
          return found ? { url: found } : { error: messages.userNotFound };
        }
        if (message.reference?.messageId) {
          const target = await repliedMessage(message);
          if (!target) return { error: messages.messageNotFound };
          return { url: await authorAvatar(target) };
        }
        return { url: await authorAvatar(message) };
      },
      produce: (_parsed, { url }) => produceAvatarImage(url, message.author.id),
    });
  }
}
