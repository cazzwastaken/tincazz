import { type Args, Command } from '@sapphire/framework';
import { ApplicationCommandType, type ChatInputCommandInteraction, type Message } from 'discord.js';
import { mentionLeftToAiChat } from '../../features/ai-chat/index.js';
import {
  authorAvatar,
  avatarById,
  avatarUrl,
  canAttachFiles,
  commandRemainder,
  hasDirectSource,
  interactionInputs,
  limits,
  messageInputs,
  messages,
  type PetpetHand,
  parsePetpetArgs,
  petpetUsage,
  pickSource,
  prefixImageError,
  prefixImageFailure,
  prefixImageUsage,
  produceImage,
  repliedMessage,
  replyData,
  replyWithImage,
  type SourceInputs,
} from '../../features/imaging/index.js';
import { everywhere } from '../../features/install/index.js';
import { serverPrefix } from '../../features/settings/prefix.js';

/** The name of the user context menu command (right-click a user > Apps). */
const petMenu = 'Pet';

/** `/petpet`, `?petpet` / `?pet` and the "Pet" user menu: a patting hand over an avatar or image. */
export class PetpetCommand extends Command {
  /** The hand that pats (`/hand` changes it). */
  protected readonly hand: PetpetHand = 'classic';

  public constructor(context: Command.LoaderContext, options: Command.Options = {}) {
    super(context, {
      name: 'petpet',
      description: 'Pet someone: a patting hand over their avatar (or an image)',
      aliases: ['pet', 'pat'],
      cooldownDelay: limits.cooldownMs,
      ...options,
    });
  }

  protected get operation() {
    return { kind: 'petpet', hand: this.hand } as const;
  }

  protected usage(prefix: string): string {
    return petpetUsage(prefix);
  }

  public override registerApplicationCommands(registry: Command.Registry) {
    this.registerSlash(registry);
    registry.registerContextMenuCommand((builder) =>
      builder
        .setName(petMenu)
        .setType(ApplicationCommandType.User)
        .setIntegrationTypes(...everywhere.integrationTypes)
        .setContexts(...everywhere.contexts),
    );
  }

  protected registerSlash(registry: Command.Registry) {
    registry.registerChatInputCommand((builder) =>
      builder
        .setName(this.name)
        .setDescription(this.description)
        .setIntegrationTypes(...everywhere.integrationTypes)
        .setContexts(...everywhere.contexts)
        .addUserOption((option) =>
          option.setName('user').setDescription('Who to pet (default: you)'),
        )
        .addAttachmentOption((option) =>
          option.setName('image').setDescription('Pet an image or GIF instead'),
        )
        .addStringOption((option) =>
          option.setName('url').setDescription('A Discord, Tenor or Giphy link'),
        ),
    );
  }

  public override async chatInputRun(interaction: ChatInputCommandInteraction) {
    const inputs = interactionInputs(interaction);
    // Nothing given pets the invoker.
    if (!hasDirectSource(inputs))
      inputs.avatarUrl = avatarUrl(interaction.user, interaction.member);
    await interaction.deferReply();
    return replyWithImage(interaction, () =>
      produceImage(inputs, this.operation, interaction.user.id),
    );
  }

  public override async contextMenuRun(interaction: Command.ContextMenuCommandInteraction) {
    if (!interaction.isUserContextMenuCommand()) return;
    const url = avatarUrl(interaction.targetUser, interaction.targetMember);
    await interaction.deferReply();
    return replyWithImage(interaction, () =>
      produceImage({ avatarUrl: url }, this.operation, interaction.user.id),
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
    const parsed = parsePetpetArgs(
      commandRemainder(message.content, prefix, args.commandContext.commandName),
    );
    if ('error' in parsed) return message.reply(prefixImageUsage(this.usage(prefix)));

    // Precedence: an attachment or link, a named user, then the replied-to message (its image when
    // it has one, else its author: replying to someone to pet them is the natural gesture), and
    // with none of those the caller's own avatar.
    let inputs: SourceInputs = await messageInputs(
      message,
      parsed.url === undefined ? {} : { url: parsed.url },
      { reply: false },
    );
    if (!hasDirectSource(inputs)) {
      if (parsed.userId !== undefined) {
        const found = await avatarById(message, parsed.userId);
        if (!found) return message.reply(prefixImageError(messages.userNotFound));
        inputs = { avatarUrl: found };
      } else if (message.reference?.messageId) {
        const target = await repliedMessage(message);
        if (!target) return message.reply(prefixImageError(messages.messageNotFound));
        const reply = replyData(target);
        inputs = pickSource({ reply }).ok ? { reply } : { avatarUrl: await authorAvatar(target) };
      } else {
        inputs = { avatarUrl: await authorAvatar(message) };
      }
    }

    if ('sendTyping' in message.channel) {
      await message.channel.sendTyping().catch(() => undefined);
    }
    const result = await produceImage(inputs, this.operation, message.author.id);
    if ('file' in result) return message.reply({ files: [result.file] });
    return message.reply(prefixImageFailure(result, this.usage(prefix)));
  }
}
