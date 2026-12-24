import { type Args, Command } from '@sapphire/framework';
import { ApplicationCommandType, type ChatInputCommandInteraction, type Message } from 'discord.js';
import {
  addAvatarSourceOptions,
  authorAvatar,
  avatarById,
  avatarUrl,
  hasDirectSource,
  imageCooldown,
  interactionInputs,
  limits,
  messageInputs,
  messages,
  type PetpetHand,
  parsePetpetArgs,
  petpetUsage,
  pickSource,
  produceImage,
  repliedMessage,
  replyData,
  replyWithImage,
  type SourceInputs,
} from '../../features/imaging/index.js';
import { runPrefixImage } from '../../features/imaging/prefix-command.js';
import { everywhere } from '../../features/install/index.js';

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
      addAvatarSourceOptions(
        builder
          .setName(this.name)
          .setDescription(this.description)
          .setIntegrationTypes(...everywhere.integrationTypes)
          .setContexts(...everywhere.contexts),
        { user: 'Who to pet (default: you)', image: 'Pet an image or GIF instead' },
      ),
    );
  }

  public override async chatInputRun(interaction: ChatInputCommandInteraction) {
    return imageCooldown(this, interaction.user.id, async () => {
      const inputs = interactionInputs(interaction);
      // Nothing given pets the invoker.
      if (!hasDirectSource(inputs))
        inputs.avatarUrl = avatarUrl(interaction.user, interaction.member);
      await interaction.deferReply();
      return replyWithImage(interaction, () =>
        produceImage(inputs, this.operation, interaction.user.id),
      );
    });
  }

  public override async contextMenuRun(interaction: Command.ContextMenuCommandInteraction) {
    return imageCooldown(this, interaction.user.id, async () => {
      if (!interaction.isUserContextMenuCommand()) return;
      const url = avatarUrl(interaction.targetUser, interaction.targetMember);
      await interaction.deferReply();
      return replyWithImage(interaction, () =>
        produceImage({ avatarUrl: url }, this.operation, interaction.user.id),
      );
    });
  }

  public override async messageRun(message: Message, args: Args) {
    return runPrefixImage(message, args, {
      usage: (prefix) => this.usage(prefix),
      parse: parsePetpetArgs,
      // Precedence: an attachment or link, a named user, then the replied-to message (its image
      // when it has one, else its author: replying to someone to pet them is the natural gesture),
      // and with none of those the caller's own avatar.
      inputs: async (parsed): Promise<SourceInputs | { error: string }> => {
        const inputs = await messageInputs(
          message,
          parsed.url === undefined ? {} : { url: parsed.url },
          { reply: false },
        );
        if (hasDirectSource(inputs)) return inputs;
        if (parsed.userId !== undefined) {
          const found = await avatarById(message, parsed.userId);
          return found ? { avatarUrl: found } : { error: messages.userNotFound };
        }
        if (message.reference?.messageId) {
          const target = await repliedMessage(message);
          if (!target) return { error: messages.messageNotFound };
          const reply = replyData(target);
          return pickSource({ reply }).ok ? { reply } : { avatarUrl: await authorAvatar(target) };
        }
        return { avatarUrl: await authorAvatar(message) };
      },
      produce: (_parsed, inputs) => produceImage(inputs, this.operation, message.author.id),
    });
  }
}
