import { type Args, Command } from '@sapphire/framework';
import { ApplicationCommandType, type ChatInputCommandInteraction, type Message } from 'discord.js';
import {
  addImageUrlOptions,
  gifUsage,
  imageCooldown,
  interactionInputs,
  limits,
  messages,
  parseGifArgs,
  prefixImageInputs,
  produceImage,
  replyData,
  replyWithImage,
} from '../../features/imaging/index.js';
import { runPrefixImage } from '../../features/imaging/prefix-command.js';
import { everywhere } from '../../features/install/index.js';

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
      addImageUrlOptions(
        builder
          .setName(this.name)
          .setDescription(this.description)
          .setIntegrationTypes(...everywhere.integrationTypes)
          .setContexts(...everywhere.contexts),
        'Image to convert',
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
    return imageCooldown(this, interaction.user.id, async () => {
      await interaction.deferReply();
      return replyWithImage(
        interaction,
        () => produceImage(interactionInputs(interaction), operation, interaction.user.id),
        'Attach an image or paste a Discord, Tenor or Giphy link.',
      );
    });
  }

  public override async contextMenuRun(interaction: Command.ContextMenuCommandInteraction) {
    return imageCooldown(this, interaction.user.id, async () => {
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
    });
  }

  public override async messageRun(message: Message, args: Args) {
    return runPrefixImage(message, args, {
      usage: gifUsage,
      parse: parseGifArgs,
      inputs: (parsed) => prefixImageInputs(message, parsed),
      produce: (_parsed, inputs) => produceImage(inputs, operation, message.author.id),
    });
  }
}
