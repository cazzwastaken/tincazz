import { type Args, Command } from '@sapphire/framework';
import { ApplicationCommandType, type ChatInputCommandInteraction, type Message } from 'discord.js';
import {
  addImageSourceOptions,
  type BubbleStyle,
  bubbleUsage,
  hasDirectSource,
  type ImageOperation,
  imageCooldown,
  interactionInputs,
  invokerMember,
  limits,
  linkedMessage,
  messageInputs,
  messageSnapshot,
  messages,
  parseBubbleArgs,
  produceImage,
  produceMessageImage,
  repliedMessage,
  replyWithImage,
  type TailSide,
} from '../../features/imaging/index.js';
import { runPrefixImage } from '../../features/imaging/prefix-command.js';
import { everywhere } from '../../features/install/index.js';

/** The name of the message context menu command (right-click a message > Apps). */
const bubbleMessageMenu = 'Bubble message';

/**
 * Sources, highest first: attachment, link, user, then a message (the replied-to message of
 * `?bubble`, or the `message` option of `/bubble`). A message with text becomes a screenshot.
 */
export class BubbleCommand extends Command {
  public constructor(context: Command.LoaderContext) {
    super(context, {
      name: 'bubble',
      description: 'Put a speech bubble on an image, GIF or message',
      cooldownDelay: limits.cooldownMs,
    });
  }

  public override registerApplicationCommands(registry: Command.Registry) {
    registry.registerChatInputCommand((builder) =>
      addImageSourceOptions(
        builder
          .setName(this.name)
          .setDescription(this.description)
          .setIntegrationTypes(...everywhere.integrationTypes)
          .setContexts(...everywhere.contexts),
      )
        .addStringOption((option) =>
          option
            .setName('message')
            .setDescription('A message link or ID: text messages become a screenshot'),
        )
        .addStringOption((option) =>
          option
            .setName('style')
            .setDescription('The bubble style (default: transparent)')
            .addChoices(
              { name: 'Transparent', value: 'transparent' },
              { name: 'White', value: 'white' },
            ),
        )
        .addStringOption((option) =>
          option
            .setName('tail')
            .setDescription('Which side the tail points to (default: left)')
            .addChoices({ name: 'Left', value: 'left' }, { name: 'Right', value: 'right' }),
        ),
    );
    registry.registerContextMenuCommand((builder) =>
      builder
        .setName(bubbleMessageMenu)
        .setType(ApplicationCommandType.Message)
        .setIntegrationTypes(...everywhere.integrationTypes)
        .setContexts(...everywhere.contexts),
    );
  }

  public override async chatInputRun(interaction: ChatInputCommandInteraction) {
    return imageCooldown(this, interaction.user.id, async () => {
      await interaction.deferReply();
      return replyWithImage(interaction, async () => {
        const op: ImageOperation = {
          kind: 'bubble',
          style: (interaction.options.getString('style') ?? 'transparent') as BubbleStyle,
          tail: (interaction.options.getString('tail') ?? 'left') as TailSide,
        };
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
    });
  }

  public override async contextMenuRun(interaction: Command.ContextMenuCommandInteraction) {
    return imageCooldown(this, interaction.user.id, async () => {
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
        return produceMessageImage(
          await messageSnapshot(target, viewer),
          { kind: 'bubble', style: 'transparent', tail: 'left' },
          interaction.user.id,
        );
      });
    });
  }

  public override async messageRun(message: Message, args: Args) {
    return runPrefixImage(message, args, {
      usage: bubbleUsage,
      parse: parseBubbleArgs,
      // The source is resolved with "typing..." already showing, as it always was here.
      produce: async (parsed) => {
        const op: ImageOperation = { kind: 'bubble', style: parsed.style, tail: parsed.tail };
        const inputs = await messageInputs(message, parsed, { reply: false });
        const direct = hasDirectSource(inputs);
        const target = direct ? null : await repliedMessage(message);
        // A reply whose message cannot be used (deleted, another channel, a forward) is not
        // "nothing given": say so instead of showing the usage.
        if (!direct && !target && message.reference?.messageId) {
          return { error: messages.messageNotFound };
        }
        return target
          ? produceMessageImage(
              await messageSnapshot(target, message.member),
              op,
              message.author.id,
            )
          : produceImage(inputs, op, message.author.id);
      },
    });
  }
}
