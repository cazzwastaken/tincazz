import { Command } from '@sapphire/framework';
import {
  type ChatInputCommandInteraction,
  PermissionFlagsBits,
  type SlashCommandStringOption,
} from 'discord.js';
import { serverOnly } from '../../features/install/index.js';
import { memberLimits } from '../../features/moderation/index.js';
import {
  type PauseTarget,
  pauseTargets,
  raidBanCommand,
  raidLimits,
  raidPauseCommand,
  raidResumeCommand,
  raidStatusCommand,
} from '../../features/raid/index.js';

const targetLabels: Record<PauseTarget, string> = {
  both: 'Invites and DMs',
  invites: 'Invites',
  dms: 'DMs between members',
};

const runs = {
  pause: raidPauseCommand,
  resume: raidResumeCommand,
  status: raidStatusCommand,
  ban: raidBanCommand,
} as const;

export class RaidCommand extends Command {
  public constructor(context: Command.LoaderContext) {
    super(context, { name: 'raid', description: 'Tools for staff during a raid (Manage Server)' });
  }

  public override registerApplicationCommands(registry: Command.Registry) {
    const what = (option: SlashCommandStringOption) =>
      option
        .setName('what')
        .setDescription('What it applies to (default: both)')
        .addChoices(...pauseTargets.map((value) => ({ name: targetLabels[value], value })));

    registry.registerChatInputCommand((builder) =>
      builder
        .setName(this.name)
        .setDescription(this.description)
        .setIntegrationTypes(...serverOnly.integrationTypes)
        .setContexts(...serverOnly.contexts)
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
        .addSubcommand((sub) =>
          sub
            .setName('pause')
            .setDescription('Pause invites and DMs between members for a while')
            .addStringOption((option) =>
              option
                .setName('duration')
                .setDescription('How long, such as 30m, 2h or 1d (up to 24 hours)')
                .setMaxLength(memberLimits.durationLength)
                .setRequired(true),
            )
            .addStringOption(what),
        )
        .addSubcommand((sub) =>
          sub.setName('resume').setDescription('End a pause early').addStringOption(what),
        )
        .addSubcommand((sub) =>
          sub.setName('status').setDescription('Show what is paused and until when'),
        )
        .addSubcommand((sub) =>
          sub
            .setName('ban')
            .setDescription('Ban a list of users at once, after you confirm (also Ban Members)')
            .addStringOption((option) =>
              option
                .setName('users')
                .setDescription(`Up to ${raidLimits.maxTargets} user IDs or mentions`)
                .setMaxLength(raidLimits.inputLength)
                .setRequired(true),
            )
            .addStringOption((option) =>
              option
                .setName('reason')
                .setDescription('The reason on every case')
                .setMaxLength(memberLimits.textLength),
            )
            .addIntegerOption((option) =>
              option
                .setName('delete-hours')
                .setDescription('Delete their recent messages too (default: none)')
                .addChoices(...memberLimits.deleteHourChoices),
            ),
        ),
    );
  }

  public override async chatInputRun(interaction: ChatInputCommandInteraction) {
    const run = runs[interaction.options.getSubcommand() as keyof typeof runs];
    return run(interaction, this.container.db);
  }
}
