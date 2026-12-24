import { type Args, Command } from '@sapphire/framework';
import type { ChatInputCommandInteraction, Message } from 'discord.js';
import {
  addImageUrlOptions,
  imageCooldown,
  limits,
  parseNamedTemplateArgs,
  runPrefixTemplate,
  runSlashTemplate,
  templateText,
  wantedOp,
  wantedUsage,
} from '../../features/imaging/index.js';
import { prefixImageGuard } from '../../features/imaging/prefix-command.js';
import { everywhere } from '../../features/install/index.js';

/** `/wanted` and `?wanted`: a parchment WANTED poster of an avatar or image, with a bounty. */
export class WantedCommand extends Command {
  public constructor(context: Command.LoaderContext) {
    super(context, {
      name: 'wanted',
      description: 'Put an avatar or image on a WANTED poster with a bounty',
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
          .setContexts(...everywhere.contexts)
          .addUserOption((option) =>
            option.setName('user').setDescription('Who is wanted (default: you)'),
          )
          .addStringOption((option) =>
            option
              .setName('reward')
              .setDescription('The reward, e.g. 5000 or 3 cookies (default: their bounty)')
              .setMaxLength(templateText.reward.chars),
          )
          .addStringOption((option) =>
            option
              .setName('name')
              .setDescription("The name on the poster (default: the user's name)")
              .setMaxLength(templateText.name.chars),
          ),
        'Use an image or GIF instead',
      ),
    );
  }

  public override async chatInputRun(interaction: ChatInputCommandInteraction) {
    return imageCooldown(this, interaction.user.id, async () => {
      const name = interaction.options.getString('name') ?? '';
      const reward = interaction.options.getString('reward') ?? '';
      return runSlashTemplate(interaction, (context) => wantedOp(name, reward, context));
    });
  }

  public override async messageRun(message: Message, args: Args) {
    return imageCooldown(this, message.author.id, async () => {
      if (!prefixImageGuard(message, args)) return;
      return runPrefixTemplate(message, args.commandContext.commandName, {
        usage: wantedUsage,
        parse: parseNamedTemplateArgs,
        build: (parsed, context) => wantedOp(parsed.name, parsed.text, context),
      });
    });
  }
}
