import { type Args, Command } from '@sapphire/framework';
import type { ChatInputCommandInteraction, Message } from 'discord.js';
import { mentionLeftToAiChat } from '../../features/ai-chat/index.js';
import {
  canAttachFiles,
  commandPrefix,
  commandRemainder,
  effectInfo,
  effectNames,
  effectUsage,
  effectValueUsage,
  interactionInputs,
  isEffectName,
  limits,
  messages,
  parseEffectArgs,
  prefixImageError,
  prefixImageFailure,
  prefixImageInputs,
  prefixImageUsage,
  produceImage,
  replyWithImage,
} from '../../features/imaging/index.js';
import { everywhere } from '../../features/install/index.js';
import { errorReply } from '../../features/ui/index.js';

/**
 * `/effect` and `?effect <name>`; every effect is also its own prefix alias (`?deepfry`, `?spin`),
 * and the invoked alias picks the effect. Sources: attachment, link, user, or a replied-to image.
 */
export class EffectCommand extends Command {
  public constructor(context: Command.LoaderContext) {
    super(context, {
      name: 'effect',
      description: 'Apply a fun effect to an image, GIF or avatar',
      aliases: [...effectNames],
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
            .setName('effect')
            .setDescription('The effect')
            .setRequired(true)
            .addChoices(
              ...effectNames.map((name) => ({ name: effectInfo[name].label, value: name })),
            ),
        )
        .addAttachmentOption((option) =>
          option.setName('image').setDescription('The image or GIF to use'),
        )
        .addStringOption((option) =>
          option.setName('url').setDescription('A Discord, Tenor or Giphy link'),
        )
        .addUserOption((option) => option.setName('user').setDescription("Use this user's avatar")),
    );
  }

  public override async chatInputRun(interaction: ChatInputCommandInteraction) {
    const effect = interaction.options.getString('effect', true);
    if (!isEffectName(effect))
      return interaction.reply(errorReply('Pick an effect from the list.'));
    await interaction.deferReply();
    return replyWithImage(
      interaction,
      () =>
        produceImage(
          interactionInputs(interaction),
          { kind: 'effect', effect },
          interaction.user.id,
        ),
      'Attach an image, paste a Discord, Tenor or Giphy link, or pick a user.',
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

    const prefix = commandPrefix(this.container.client);
    const invoked = args.commandContext.commandName;
    const alias = invoked.toLowerCase();
    const parsed = parseEffectArgs(
      commandRemainder(message.content, prefix, invoked),
      isEffectName(alias) ? alias : undefined,
    );
    if ('error' in parsed) {
      return message.reply(
        parsed.error === 'value'
          ? prefixImageError(effectValueUsage(prefix, parsed.effect, parsed.message))
          : prefixImageUsage(effectUsage(prefix)),
      );
    }

    const inputs = await prefixImageInputs(message, parsed);
    if ('error' in inputs) return message.reply(prefixImageError(inputs.error));
    if ('sendTyping' in message.channel) {
      await message.channel.sendTyping().catch(() => undefined);
    }
    const result = await produceImage(
      inputs,
      { kind: 'effect', effect: parsed.effect, value: parsed.value },
      message.author.id,
    );
    if ('file' in result) return message.reply({ files: [result.file] });
    return message.reply(prefixImageFailure(result, effectUsage(prefix)));
  }
}
