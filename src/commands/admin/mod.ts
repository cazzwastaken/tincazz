import { Command } from '@sapphire/framework';
import {
  type ChatInputCommandInteraction,
  PermissionFlagsBits,
  type SlashCommandBooleanOption,
  type SlashCommandIntegerOption,
  type SlashCommandStringOption,
  type SlashCommandUserOption,
} from 'discord.js';
import { serverOnly } from '../../features/install/index.js';
import { memberLimits, memberModerationCommand } from '../../features/moderation/index.js';

const selectedUser = (option: SlashCommandUserOption) =>
  option.setName('user').setDescription('The user');
const member = (option: SlashCommandUserOption) => selectedUser(option).setRequired(true);
const userId = (option: SlashCommandStringOption) =>
  option
    .setName('user-id')
    .setDescription('Discord user ID (use Copy User ID)')
    .setMinLength(memberLimits.minIdLength)
    .setMaxLength(memberLimits.maxIdLength);
const reason = (option: SlashCommandStringOption) =>
  option.setName('reason').setDescription('Staff reason').setMaxLength(memberLimits.textLength);
const caseId = (option: SlashCommandIntegerOption) =>
  option.setName('id').setDescription('The case number').setMinValue(1).setRequired(true);
const notify = (option: SlashCommandBooleanOption) =>
  option
    .setName('notify')
    .setDescription('DM the member (default: the server setting, on unless changed)');
const includeReason = (option: SlashCommandBooleanOption) =>
  option
    .setName('include-reason')
    .setDescription('Put the reason in the DM (default: the server setting, on unless changed)');

export class ModCommand extends Command {
  public constructor(context: Command.LoaderContext) {
    super(context, { name: 'mod', description: 'Moderate members and view staff cases' });
  }

  public override registerApplicationCommands(registry: Command.Registry) {
    registry.registerChatInputCommand((builder) =>
      builder
        .setName(this.name)
        .setDescription(this.description)
        .setIntegrationTypes(...serverOnly.integrationTypes)
        .setContexts(...serverOnly.contexts)
        // Hidden from ordinary members by default; admins can change it in Integrations. Each
        // subcommand still checks its own permission when it runs.
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
        .addSubcommand((sub) =>
          sub
            .setName('warn')
            .setDescription('Record a warning against a member')
            .addUserOption(member)
            .addStringOption((option) => reason(option).setRequired(true))
            .addBooleanOption(notify)
            .addBooleanOption(includeReason),
        )
        .addSubcommand((sub) =>
          sub
            .setName('revoke-warning')
            .setDescription('Revoke a warning without erasing either record')
            .addIntegerOption(caseId)
            .addStringOption(reason),
        )
        .addSubcommand((sub) =>
          sub
            .setName('note')
            .setDescription('Add a private staff note to a member’s history')
            .addUserOption(member)
            .addStringOption((option) =>
              option
                .setName('text')
                .setDescription('The note, visible only when staff open the case')
                .setMaxLength(memberLimits.textLength)
                .setRequired(true),
            ),
        )
        .addSubcommand((sub) =>
          sub
            .setName('kick')
            .setDescription('Kick a member (Kick Members)')
            .addUserOption(member)
            .addStringOption(reason)
            .addBooleanOption(notify)
            .addBooleanOption(includeReason),
        )
        .addSubcommand((sub) =>
          sub
            .setName('ban')
            .setDescription('Ban a user by selection or ID (Ban Members)')
            .addUserOption(selectedUser)
            .addStringOption(userId)
            .addStringOption(reason)
            .addIntegerOption((option) =>
              option
                .setName('delete-hours')
                .setDescription('Hours of messages to delete (default: keep all messages)')
                .setMinValue(1)
                .setMaxValue(memberLimits.deleteHours),
            )
            .addBooleanOption(notify)
            .addBooleanOption(includeReason),
        )
        .addSubcommand((sub) =>
          sub
            .setName('unban')
            .setDescription('Remove a ban by user ID (Ban Members)')
            .addStringOption((option) => userId(option).setRequired(true))
            .addStringOption(reason),
        )
        .addSubcommand((sub) =>
          sub
            .setName('timeout')
            .setDescription('Time out a member for up to 28 days (Moderate Members)')
            .addUserOption(member)
            .addStringOption((option) =>
              option
                .setName('duration')
                .setDescription('How long, such as 30m, 12h, 7d or 2w (up to 28 days)')
                .setMaxLength(memberLimits.durationLength)
                .setRequired(true),
            )
            .addStringOption(reason)
            .addBooleanOption(notify)
            .addBooleanOption(includeReason),
        )
        .addSubcommand((sub) =>
          sub
            .setName('untimeout')
            .setDescription('Remove a member’s timeout (Moderate Members)')
            .addUserOption(member)
            .addStringOption(reason),
        )
        .addSubcommand((sub) =>
          sub
            .setName('case')
            .setDescription('Privately view a staff case from this server')
            .addIntegerOption(caseId),
        )
        .addSubcommand((sub) =>
          sub
            .setName('history')
            .setDescription('Privately view recent cases for a user, including departed members')
            .addUserOption(selectedUser)
            .addStringOption(userId)
            .addIntegerOption((option) =>
              option
                .setName('before')
                .setDescription('Show cases before this number')
                .setMinValue(1),
            )
            .addBooleanOption((option) =>
              option
                .setName('active-warnings')
                .setDescription('Only show warnings still in effect'),
            ),
        ),
    );
  }

  public override chatInputRun(interaction: ChatInputCommandInteraction) {
    return memberModerationCommand(interaction, this.container.db);
  }
}
