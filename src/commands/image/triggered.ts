import { type Args, Command } from '@sapphire/framework';
import type { ChatInputCommandInteraction, Message } from 'discord.js';
import {
  addAvatarSourceOptions,
  imageCooldown,
  limits,
  parseSourceOnlyArgs,
  runPrefixTemplate,
  runSlashTemplate,
  triggeredUsage,
} from '../../features/imaging/index.js';
import { prefixImageGuard } from '../../features/imaging/prefix-command.js';
import { everywhere } from '../../features/install/index.js';

/** `/triggered` and `?triggered`: a shaking, red-tinted "TRIGGERED" GIF of an avatar or image. */
export class TriggeredCommand extends Command {
  public constructor(context: Command.LoaderContext) {
    super(context, {
      name: 'triggered',
      description: 'Make a shaking TRIGGERED GIF of an avatar or image',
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
          .setContexts(...everywhere.contexts),
      ),
    );
  }

  public override async chatInputRun(interaction: ChatInputCommandInteraction) {
    return imageCooldown(this, interaction.user.id, async () => {
      return runSlashTemplate(interaction, () => ({ kind: 'triggered' }));
    });
  }

  public override async messageRun(message: Message, args: Args) {
    return imageCooldown(this, message.author.id, async () => {
      if (!prefixImageGuard(message, args)) return;
      return runPrefixTemplate(message, args.commandContext.commandName, {
        usage: triggeredUsage,
        parse: parseSourceOnlyArgs,
        build: () => ({ kind: 'triggered' }),
      });
    });
  }
}
