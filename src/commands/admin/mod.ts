import { Command } from '@sapphire/framework';
import {
  ApplicationCommandType,
  type ChatInputCommandInteraction,
  PermissionFlagsBits,
  type SlashCommandBooleanOption,
  type SlashCommandIntegerOption,
  type SlashCommandStringOption,
  type SlashCommandUserOption,
} from 'discord.js';
import { serverOnly } from '../../features/install/index.js';
import {
  historyMenu,
  memberLimits,
  memberModerationCommand,
} from '../../features/moderation/index.js';

/** The user context menu (right-click a user > Apps) that opens their `/mod history`. */
const historyMenuName = 'Mod history';

const selectedUser = (option: SlashCommandUserOption) =>
  option.setName('user').setDescription('Who to act on (or use user-id)');
const member = (option: SlashCommandUserOption) =>
  option.setName('user').setDescription('The member to act on').setRequired(true);
const userId = (option: SlashCommandStringOption) =>
  option
    .setName('user-id')
    .setDescription(
      'Their Discord user ID, for someone not in the server (right-click > Copy User ID)',
    )
    .setMinLength(memberLimits.minIdLength)
    .setMaxLength(memberLimits.maxIdLength);
const reason = (option: SlashCommandStringOption) =>
  option
    .setName('reason')
    .setDescription('Why; saved in the case and the mod log, and put in the DM if one is sent')
    .setMaxLength(memberLimits.textLength);
const caseNumber = (name: string, description: string) => (option: SlashCommandIntegerOption) =>
  option.setName(name).setDescription(description).setMinValue(1).setRequired(true);
const notify = (option: SlashCommandBooleanOption) =>
  option
    .setName('notify')
    .setDescription('DM them about it (default: the server setting, on unless changed)');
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
            .setDescription('Record a warning, for a member or someone who left (no DM then)')
            .addStringOption((option) => reason(option).setRequired(true))
            .addUserOption(selectedUser)
            .addStringOption(userId)
            .addBooleanOption(notify)
            .addBooleanOption(includeReason),
        )
        .addSubcommand((sub) =>
          sub
            .setName('revoke-warning')
            .setDescription('Revoke a warning without erasing either record')
            .addIntegerOption(caseNumber('case', 'The case number of the warning to revoke'))
            .addStringOption(reason),
        )
        .addSubcommand((sub) =>
          sub
            .setName('note')
            .setDescription('Add a private staff note to a user’s history, even after they left')
            .addStringOption((option) =>
              option
                .setName('text')
                .setDescription('The note, visible only when staff open the case')
                .setMaxLength(memberLimits.textLength)
                .setRequired(true),
            )
            .addUserOption(selectedUser)
            .addStringOption(userId),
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
                .setDescription('Also delete their recent messages (default: don’t delete any)')
                .addChoices(...memberLimits.deleteHourChoices),
            )
            .addStringOption((option) =>
              option
                .setName('duration')
                .setDescription(
                  'Lift it after, such as 30m, 12h, 7d or 2w (1 minute to 365 days; default: never)',
                )
                .setMaxLength(memberLimits.durationLength),
            )
            .addBooleanOption(notify)
            .addBooleanOption(includeReason),
        )
        .addSubcommand((sub) =>
          sub
            .setName('unban')
            .setDescription('Lift a ban, by user ID (Ban Members)')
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
                .setDescription('How long, such as 30m, 12h, 7d or 2w (1 minute to 28 days)')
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
            .setDescription('Privately read one case from this server, note text included')
            .addIntegerOption(
              caseNumber('id', 'The case number, from /mod history or the mod log'),
            ),
        )
        .addSubcommand((sub) =>
          sub
            .setName('history')
            .setDescription('Privately browse a user’s cases, newest first, even after they left')
            .addUserOption((option) =>
              option.setName('user').setDescription('Whose cases to show (or use user-id)'),
            )
            .addStringOption(userId)
            .addBooleanOption((option) =>
              option
                .setName('active-warnings')
                .setDescription('Only show warnings that were not revoked'),
            ),
        ),
    );
    registry.registerContextMenuCommand((builder) =>
      builder
        .setName(historyMenuName)
        .setType(ApplicationCommandType.User)
        .setIntegrationTypes(...serverOnly.integrationTypes)
        .setContexts(...serverOnly.contexts)
        // Like /mod: hidden by default, and the history checks staff permissions when it runs.
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages),
    );
  }

  public override chatInputRun(interaction: ChatInputCommandInteraction) {
    return memberModerationCommand(interaction, this.container.db);
  }

  public override async contextMenuRun(interaction: Command.ContextMenuCommandInteraction) {
    if (!interaction.isUserContextMenuCommand()) return;
    return historyMenu(interaction, this.container.db);
  }
}
