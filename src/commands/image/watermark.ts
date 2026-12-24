import { type Args, Command } from '@sapphire/framework';
import type { ChatInputCommandInteraction, Message } from 'discord.js';
import {
  addAvatarSourceOptions,
  imageCooldown,
  isWatermarkStyle,
  limits,
  parseWatermarkArgs,
  runPrefixTemplate,
  runSlashTemplate,
  watermarkLabels,
  watermarkStyles,
  watermarkUsage,
} from '../../features/imaging/index.js';
import { prefixImageGuard } from '../../features/imaging/prefix-command.js';
import { everywhere } from '../../features/install/index.js';
import { errorReply } from '../../features/ui/index.js';

/**
 * `/watermark` and `?watermark <style>`; every style is also its own prefix alias (`?ifunny`,
 * `?hypercam`), and the invoked alias picks the style. Text-only parodies, no logos.
 */
export class WatermarkCommand extends Command {
  public constructor(context: Command.LoaderContext) {
    super(context, {
      name: 'watermark',
      description: 'Stamp a parody watermark (iFunny, HyperCam, Bandicam...) on an image',
      aliases: [...watermarkStyles],
      cooldownDelay: limits.cooldownMs,
    });
  }

  public override registerApplicationCommands(registry: Command.Registry) {
    registry.registerChatInputCommand((builder) =>
      addAvatarSourceOptions(
        builder
          .setName(this.name)
          .setDescription(this.description)
          .setIntegrationTypes(...everywhere.integrationTypes)
          .setContexts(...everywhere.contexts)
          .addStringOption((option) =>
            option
              .setName('style')
              .setDescription('The watermark')
              .setRequired(true)
              .addChoices(
                ...watermarkStyles.map((style) => ({ name: watermarkLabels[style], value: style })),
              ),
          ),
      ),
    );
  }

  public override async chatInputRun(interaction: ChatInputCommandInteraction) {
    return imageCooldown(this, interaction.user.id, async () => {
      const style = interaction.options.getString('style', true);
      if (!isWatermarkStyle(style)) {
        return interaction.reply(errorReply('Pick a watermark from the list.'));
      }
      return runSlashTemplate(interaction, () => ({ kind: 'watermark', style }));
    });
  }

  public override async messageRun(message: Message, args: Args) {
    return imageCooldown(this, message.author.id, async () => {
      if (!prefixImageGuard(message, args)) return;
      return runPrefixTemplate(message, args.commandContext.commandName, {
        usage: watermarkUsage,
        parse: (rest, invoked) =>
          parseWatermarkArgs(rest, isWatermarkStyle(invoked) ? invoked : undefined),
        build: (parsed) => ({ kind: 'watermark', style: parsed.style }),
      });
    });
  }
}
