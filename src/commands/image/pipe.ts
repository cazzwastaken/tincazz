import { type Args, Command } from '@sapphire/framework';
import type { AutocompleteInteraction, ChatInputCommandInteraction, Message } from 'discord.js';
import {
  addImageSourceOptions,
  imageCooldown,
  interactionInputs,
  limits,
  maxPipeSteps,
  parsePipeArgs,
  parsePipeChain,
  pipeChoices,
  pipeStepUsage,
  pipeUsage,
  prefixImageInputs,
  produceImage,
  replyWithImage,
} from '../../features/imaging/index.js';
import { runPrefixImage } from '../../features/imaging/prefix-command.js';
import { everywhere } from '../../features/install/index.js';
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
      addImageSourceOptions(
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
          ),
      ),
    );
  }

  public override async chatInputRun(interaction: ChatInputCommandInteraction) {
    return imageCooldown(this, interaction.user.id, async () => {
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
    });
  }

  /**
   * Completes the last effect of the pipe typed so far, keeping the ones before it. Runs without
   * preconditions, so also in DMs and servers without the bot; it reads nothing but the option.
   */
  public override async autocompleteRun(interaction: AutocompleteInteraction) {
    return interaction.respond(pipeChoices(String(interaction.options.getFocused())));
  }

  public override async messageRun(message: Message, args: Args) {
    return runPrefixImage(message, args, {
      usage: pipeUsage,
      parse: (rest, { prefix }) => {
        const parsed = parsePipeArgs(rest);
        return 'error' in parsed && parsed.error === 'step'
          ? { reject: pipeStepUsage(prefix, parsed.message) }
          : parsed;
      },
      inputs: (parsed) => prefixImageInputs(message, parsed),
      produce: (parsed, inputs) =>
        produceImage(inputs, { kind: 'pipe', steps: parsed.steps }, message.author.id),
    });
  }
}
