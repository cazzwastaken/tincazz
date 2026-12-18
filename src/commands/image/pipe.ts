import { type Args, Command } from '@sapphire/framework';
import type { AutocompleteInteraction, ChatInputCommandInteraction, Message } from 'discord.js';
import { mentionLeftToAiChat } from '../../features/ai-chat/index.js';
import {
  canAttachFiles,
  commandRemainder,
  interactionInputs,
  limits,
  maxPipeSteps,
  messages,
  parsePipeArgs,
  parsePipeChain,
  pipeChoices,
  pipeStepUsage,
  pipeUsage,
  prefixImageError,
  prefixImageFailure,
  prefixImageInputs,
  prefixImageUsage,
  produceImage,
  replyWithImage,
} from '../../features/imaging/index.js';
import { everywhere } from '../../features/install/index.js';
import { serverPrefix } from '../../features/settings/prefix.js';
import { errorReply } from '../../features/ui/index.js';

/** The longest `effects` text `/pipe` takes: five long labels with values and separators fit. */
const maxPipeText = 200;

/**
 * `/pipe` and `?pipe` (also `?chain`): up to `maxPipeSteps` effects of `/effect`, each applied to
 * what the one before made, as one image job (`deepfry > swirl 5 > speed`). Sources as `/effect`.
 */
export class PipeCommand extends Command {
  public constructor(context: Command.LoaderContext) {
    super(context, {
      name: 'pipe',
      description: `Chain up to ${maxPipeSteps} effects on an image, GIF or avatar`,
      aliases: ['chain'],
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
            .setName('effects')
            .setDescription('Effects in order, like: deepfry > swirl 5 > speed')
            .setRequired(true)
            .setMaxLength(maxPipeText)
            .setAutocomplete(true),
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
    // Autocomplete only suggests: the option can hold any text.
    const parsed = parsePipeChain(interaction.options.getString('effects', true));
    if ('error' in parsed) return interaction.reply(errorReply(parsed.error));
    await interaction.deferReply();
    return replyWithImage(
      interaction,
      () =>
        produceImage(
          interactionInputs(interaction),
          { kind: 'pipe', steps: parsed.steps },
          interaction.user.id,
        ),
      'Attach an image, paste a Discord, Tenor or Giphy link, or pick a user.',
    );
  }

  /**
   * Completes the last effect of the pipe typed so far, keeping the ones before it. Runs without
   * preconditions, so also in DMs and servers without the bot; it reads nothing but the option.
   */
  public override async autocompleteRun(interaction: AutocompleteInteraction) {
    return interaction.respond(pipeChoices(String(interaction.options.getFocused())));
  }

  public override async messageRun(message: Message, args: Args) {
    // Prefix commands need the bot in the server; DMs and the like have the slash commands. A
    // mention (`@Tincazz chain ...`) is left to AI chat when AI chat answers there.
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
    const parsed = parsePipeArgs(
      commandRemainder(message.content, prefix, args.commandContext.commandName),
    );
    if ('error' in parsed) {
      return message.reply(
        parsed.error === 'step'
          ? prefixImageError(pipeStepUsage(prefix, parsed.message))
          : prefixImageUsage(pipeUsage(prefix)),
      );
    }

    const inputs = await prefixImageInputs(message, parsed);
    if ('error' in inputs) return message.reply(prefixImageError(inputs.error));
    if ('sendTyping' in message.channel) {
      await message.channel.sendTyping().catch(() => undefined);
    }
    const result = await produceImage(
      inputs,
      { kind: 'pipe', steps: parsed.steps },
      message.author.id,
    );
    if ('file' in result) return message.reply({ files: [result.file] });
    return message.reply(prefixImageFailure(result, pipeUsage(prefix)));
  }
}
