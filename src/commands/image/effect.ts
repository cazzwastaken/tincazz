import { type Args, Command } from '@sapphire/framework';
import type { AutocompleteInteraction, ChatInputCommandInteraction, Message } from 'discord.js';
import {
  addImageSourceOptions,
  effectChoices,
  effectNames,
  effectUsage,
  effectValueChoices,
  effectValueUsage,
  imageCooldown,
  interactionInputs,
  isEffectName,
  limits,
  parseEffectArgs,
  parseEffectOptions,
  prefixImageInputs,
  produceImage,
  replyWithImage,
} from '../../features/imaging/index.js';
import { runPrefixImage } from '../../features/imaging/prefix-command.js';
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
      addImageSourceOptions(
        builder
          .setName(this.name)
          .setDescription(this.description)
          .setIntegrationTypes(...everywhere.integrationTypes)
          .setContexts(...everywhere.contexts)
          // Autocomplete, not choices: Discord takes at most 25 choices.
          .addStringOption((option) =>
            option
              .setName('effect')
              .setDescription('The effect: start typing to search by name or family')
              .setRequired(true)
              .setAutocomplete(true),
          )
          .addStringOption((option) =>
            option
              .setName('value')
              .setDescription('For effects that take a value, like a colour for tint')
              .setAutocomplete(true),
          ),
      ),
    );
  }

  public override async chatInputRun(interaction: ChatInputCommandInteraction) {
    return imageCooldown(this, interaction.user.id, async () => {
      // Autocomplete only suggests: the options can hold any text.
      const parsed = parseEffectOptions(
        interaction.options.getString('effect', true),
        interaction.options.getString('value'),
      );
      if ('error' in parsed) return interaction.reply(errorReply(parsed.error));
      await interaction.deferReply();
      return replyWithImage(
        interaction,
        () =>
          produceImage(
            interactionInputs(interaction),
            { kind: 'effect', effect: parsed.effect, value: parsed.value },
            interaction.user.id,
          ),
        'Attach an image, paste a Discord, Tenor or Giphy link, or pick a user.',
      );
    });
  }

  /**
   * Suggests effects, or values for the chosen effect's parameter. Runs without preconditions, so
   * also in DMs and servers without the bot; it reads nothing but the typed options.
   */
  public override async autocompleteRun(interaction: AutocompleteInteraction) {
    const focused = interaction.options.getFocused(true);
    const typed = String(focused.value);
    return interaction.respond(
      focused.name === 'value'
        ? effectValueChoices(interaction.options.getString('effect'), typed)
        : effectChoices(typed),
    );
  }

  public override async messageRun(message: Message, args: Args) {
    return runPrefixImage(message, args, {
      usage: effectUsage,
      parse: (rest, { prefix, invoked }) => {
        const alias = invoked.toLowerCase();
        const parsed = parseEffectArgs(rest, isEffectName(alias) ? alias : undefined);
        return 'error' in parsed && parsed.error === 'value'
          ? { reject: effectValueUsage(prefix, parsed.effect, parsed.message) }
          : parsed;
      },
      inputs: (parsed) => prefixImageInputs(message, parsed),
      produce: (parsed, inputs) =>
        produceImage(
          inputs,
          { kind: 'effect', effect: parsed.effect, value: parsed.value },
          message.author.id,
        ),
    });
  }
}
