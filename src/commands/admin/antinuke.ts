import { type Args, Command } from '@sapphire/framework';
import {
  type ChatInputCommandInteraction,
  type Message,
  PermissionFlagsBits,
  type SlashCommandUserOption,
} from 'discord.js';
import {
  antinukeCommand,
  antinukeLimits,
  antinukePrefixCommand,
} from '../../features/antinuke/index.js';
import { serverOnly } from '../../features/install/index.js';

const user = (description: string) => (option: SlashCommandUserOption) =>
  option.setName('user').setDescription(description).setRequired(true);

/**
 * `/antinuke`: hidden behind Administrator by default; every subcommand checks access at run time.
 * `?antinuke restore` only ends the sender's own quarantine.
 */
export class AntinukeCommand extends Command {
  public constructor(context: Command.LoaderContext) {
    super(context, {
      name: 'antinuke',
      description: 'Watch for mass bans, kicks, prunes and deletes (owner or highest-role admins)',
    });
  }

  public override registerApplicationCommands(registry: Command.Registry) {
    registry.registerChatInputCommand((builder) =>
      builder
        .setName(this.name)
        .setDescription(this.description)
        .setIntegrationTypes(...serverOnly.integrationTypes)
        .setContexts(...serverOnly.contexts)
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
        .addSubcommand((sub) =>
          sub
            .setName('enable')
            .setDescription('Turn it on, or change its limit or mode')
            .addIntegerOption((option) =>
              option
                .setName('threshold')
                .setDescription(
                  `Actions by one person that set it off (default ${antinukeLimits.defaultThreshold})`,
                )
                .setMinValue(antinukeLimits.minThreshold)
                .setMaxValue(antinukeLimits.maxThreshold),
            )
            .addIntegerOption((option) =>
              option
                .setName('seconds')
                .setDescription(
                  `Within how many seconds (default ${antinukeLimits.defaultWindowSeconds})`,
                )
                .setMinValue(antinukeLimits.minWindowSeconds)
                .setMaxValue(antinukeLimits.maxWindowSeconds),
            )
            .addStringOption((option) =>
              option
                .setName('mode')
                .setDescription('What happens then (default: quarantine)')
                .addChoices(
                  {
                    name: 'Quarantine: remove their moderator roles and alert',
                    value: 'quarantine',
                  },
                  { name: 'Alert only: change nothing', value: 'alert' },
                ),
            ),
        )
        .addSubcommand((sub) => sub.setName('disable').setDescription('Turn it off'))
        .addSubcommand((sub) =>
          sub
            .setName('trust')
            .setDescription('Alert on a user or bot without quarantining them')
            .addUserOption(user('The user or bot to trust')),
        )
        .addSubcommand((sub) =>
          sub
            .setName('untrust')
            .setDescription('Allow anti-nuke to quarantine a trusted user or bot again')
            .addUserOption(user('The user or bot to stop trusting')),
        )
        .addSubcommand((sub) =>
          sub.setName('status').setDescription('Whether protection is effective, and what to fix'),
        )
        .addSubcommand((sub) =>
          sub
            .setName('restore')
            .setDescription('End a quarantine and give back the roles it removed')
            .addUserOption(user('Who was quarantined')),
        ),
    );
  }

  public override async messageRun(message: Message, args: Args) {
    const words = (await args.repeatResult('string')).unwrapOr([]);
    return antinukePrefixCommand(message, words);
  }

  public override chatInputRun(interaction: ChatInputCommandInteraction) {
    return antinukeCommand(interaction);
  }
}
