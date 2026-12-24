import { type Args, Command } from '@sapphire/framework';
import type { ChatInputCommandInteraction, Message } from 'discord.js';
import {
  addAvatarSourceOptions,
  imageCooldown,
  jailUsage,
  limits,
  parseSourceOnlyArgs,
  runPrefixTemplate,
  runSlashTemplate,
} from '../../features/imaging/index.js';
import { prefixImageGuard } from '../../features/imaging/prefix-command.js';
import { everywhere } from '../../features/install/index.js';

/** `/jail` and `?jail`: an avatar or image in greyscale behind steel bars. */
export class JailCommand extends Command {
  public constructor(context: Command.LoaderContext) {
    super(context, {
      name: 'jail',
      description: 'Put an avatar or image behind bars',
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
      return runSlashTemplate(interaction, () => ({ kind: 'jail' }));
    });
  }

  public override async messageRun(message: Message, args: Args) {
    return imageCooldown(this, message.author.id, async () => {
      if (!prefixImageGuard(message, args)) return;
      return runPrefixTemplate(message, args.commandContext.commandName, {
        usage: jailUsage,
        parse: parseSourceOnlyArgs,
        build: () => ({ kind: 'jail' }),
      });
    });
  }
}
