import {
  ChannelType,
  PermissionFlagsBits,
  type SlashCommandBooleanOption,
  type SlashCommandBuilder,
  type SlashCommandChannelOption,
  type SlashCommandIntegerOption,
  type SlashCommandStringOption,
  type SlashCommandUserOption,
} from 'discord.js';
import { channelLimits } from './channel-actions.js';
import type { MemberAction } from './member-authority.js';
import { memberLimits } from './member-inputs.js';

/** The channel actions a channel command can run. */
export type ChannelCommandAction = 'purge' | 'slowmode' | 'lock' | 'unlock';

/**
 * One moderation command: the slash command, its prefix form and who may see it.
 *
 * `permissions` is Discord's default member permission mask, which is one bitfield a member must
 * hold in full. It only decides whether the command is offered; the command checks its own
 * permission (and the bot's) again when it runs, so a server can widen it in Integrations.
 */
export interface ModerationCommandSpec {
  /** The slash command name, and the prefix command name. */
  name: string;
  /** The slash command description (1 to 100 characters). */
  description: string;
  /** The default member permissions: who sees the command at all. */
  permissions: bigint;
  /** The prefix form after the prefix (`warn <user> <reason>`), shown when its arguments do not make sense. */
  usage: string;
  /** Whether this command acts on a member or on a channel. */
  kind: 'member' | 'channel';
  /** The action this command runs, for the shared execution path. */
  action: MemberAction | ChannelCommandAction;
  /** Adds the command's options to the slash command. */
  options: (builder: SlashCommandBuilder) => void;
}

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
const textChannel = (option: SlashCommandChannelOption) =>
  option
    .setName('channel')
    .setDescription('Channel to moderate (default: this channel)')
    .addChannelTypes(ChannelType.GuildText);
const postingChannel = (option: SlashCommandChannelOption) =>
  option
    .setName('channel')
    .setDescription('Channel to moderate (default: this channel)')
    .addChannelTypes(ChannelType.GuildText)
    .addChannelTypes(ChannelType.GuildAnnouncement);
const channelReason = (option: SlashCommandStringOption) =>
  option
    .setName('reason')
    .setDescription('Reason to record in the moderation case')
    .setMaxLength(channelLimits.maxReason);

/**
 * The commands that act on a member or read their cases.
 *
 * Warnings, notes, revocations and the case views are open to any of the staff permissions, and
 * Discord's mask can only ask for one permission, so they keep the mask the old `/mod` command
 * used. The permission each action really needs is checked when the command runs.
 */
export const memberCommandSpecs = {
  warn: {
    name: 'warn',
    description: 'Record a warning, for a member or someone who left (no DM then)',
    permissions: PermissionFlagsBits.ManageMessages,
    usage: 'warn <user> <reason>',
    kind: 'member',
    action: 'warn',
    options: (builder) => {
      builder
        .addStringOption((option) => reason(option).setRequired(true))
        .addUserOption(selectedUser)
        .addStringOption(userId)
        .addBooleanOption(notify)
        .addBooleanOption(includeReason);
    },
  },
  'revoke-warning': {
    name: 'revoke-warning',
    description: 'Revoke a warning without erasing either record',
    permissions: PermissionFlagsBits.ManageMessages,
    usage: 'revoke-warning <case> [reason]',
    kind: 'member',
    action: 'revoke-warning',
    options: (builder) => {
      builder
        .addIntegerOption(caseNumber('case', 'The case number of the warning to revoke'))
        .addStringOption(reason);
    },
  },
  note: {
    name: 'note',
    description: 'Add a private staff note to a user’s history, even after they left',
    permissions: PermissionFlagsBits.ManageMessages,
    usage: 'note <user> <text>',
    kind: 'member',
    action: 'note',
    options: (builder) => {
      builder
        .addStringOption((option) =>
          option
            .setName('text')
            .setDescription('The note, visible only when staff open the case')
            .setMaxLength(memberLimits.textLength)
            .setRequired(true),
        )
        .addUserOption(selectedUser)
        .addStringOption(userId);
    },
  },
  kick: {
    name: 'kick',
    description: 'Kick a member (Kick Members)',
    permissions: PermissionFlagsBits.KickMembers,
    usage: 'kick <user> [reason]',
    kind: 'member',
    action: 'kick',
    options: (builder) => {
      builder
        .addUserOption(member)
        .addStringOption(reason)
        .addBooleanOption(notify)
        .addBooleanOption(includeReason);
    },
  },
  ban: {
    name: 'ban',
    description: 'Ban a user by selection or ID (Ban Members)',
    permissions: PermissionFlagsBits.BanMembers,
    usage: 'ban <user> [reason] [--duration 7d] [--delete-hours 24]',
    kind: 'member',
    action: 'ban',
    options: (builder) => {
      builder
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
        .addBooleanOption(includeReason);
    },
  },
  unban: {
    name: 'unban',
    description: 'Lift a ban, by user ID (Ban Members)',
    permissions: PermissionFlagsBits.BanMembers,
    usage: 'unban <user-id> [reason]',
    kind: 'member',
    action: 'unban',
    options: (builder) => {
      builder.addStringOption((option) => userId(option).setRequired(true)).addStringOption(reason);
    },
  },
  timeout: {
    name: 'timeout',
    description: 'Time out a member for up to 28 days (Moderate Members)',
    permissions: PermissionFlagsBits.ModerateMembers,
    usage: 'timeout <user> <duration> [reason]',
    kind: 'member',
    action: 'timeout',
    options: (builder) => {
      builder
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
        .addBooleanOption(includeReason);
    },
  },
  untimeout: {
    name: 'untimeout',
    description: 'Remove a member’s timeout (Moderate Members)',
    permissions: PermissionFlagsBits.ModerateMembers,
    usage: 'untimeout <user> [reason]',
    kind: 'member',
    action: 'untimeout',
    options: (builder) => {
      builder.addUserOption(member).addStringOption(reason);
    },
  },
  case: {
    name: 'case',
    description: 'Privately read one case from this server, note text included',
    permissions: PermissionFlagsBits.ManageMessages,
    usage: 'case <case>',
    kind: 'member',
    action: 'case',
    options: (builder) => {
      builder.addIntegerOption(caseNumber('id', 'The case number, from /history or the mod log'));
    },
  },
  'edit-case': {
    name: 'edit-case',
    description: 'Correct the reason of a case; the original stays readable',
    permissions: PermissionFlagsBits.ManageMessages,
    usage: 'edit-case <case> <new reason>',
    kind: 'member',
    action: 'edit-case',
    options: (builder) => {
      builder
        .addIntegerOption(caseNumber('case', 'The case number, from /history or the mod log'))
        .addStringOption((option) =>
          reason(option)
            .setDescription('The new reason, or the new text of a note')
            .setRequired(true),
        );
    },
  },
  history: {
    name: 'history',
    description: 'Privately browse a user’s cases, newest first, even after they left',
    permissions: PermissionFlagsBits.ManageMessages,
    usage: 'history <user> [--active-warnings]',
    kind: 'member',
    action: 'history',
    options: (builder) => {
      builder
        .addUserOption(selectedUser)
        .addStringOption(userId)
        .addBooleanOption((option) =>
          option
            .setName('active-warnings')
            .setDescription('Only show warnings that were not revoked'),
        );
    },
  },
} as const satisfies Record<string, ModerationCommandSpec>;

/** The commands that act on a channel. */
export const channelCommandSpecs = {
  purge: {
    name: 'purge',
    description: 'Check recent messages and delete them after you confirm (Manage Messages)',
    permissions: PermissionFlagsBits.ManageMessages,
    usage: 'purge <count | until <message>> [reason] [--author <user>]',
    kind: 'channel',
    action: 'purge',
    options: (builder) => {
      builder
        .addIntegerOption((option) =>
          option
            .setName('count')
            .setDescription(
              'How many of the newest messages to check (1-100); pinned and 14+ day old ones stay',
            )
            .setMinValue(1)
            .setMaxValue(channelLimits.maxPurge),
        )
        .addStringOption((option) =>
          option
            .setName('until')
            .setDescription(
              'Instead of count: a message link or ID; checks what is newer (100 at most) and keeps it',
            ),
        )
        .addChannelOption(postingChannel)
        .addStringOption(channelReason)
        .addUserOption((option) =>
          option
            .setName('author')
            .setDescription('Of the messages checked, only delete this person’s'),
        );
    },
  },
  slowmode: {
    name: 'slowmode',
    description: 'Set slowmode in a text channel (Manage Channels)',
    permissions: PermissionFlagsBits.ManageChannels,
    usage: 'slowmode <duration> [reason]',
    kind: 'channel',
    action: 'slowmode',
    options: (builder) => {
      builder
        .addStringOption((option) =>
          option
            .setName('duration')
            .setDescription('Delay such as 10s, 5m or 1h (up to 6h); off or 0 turns it off')
            .setMaxLength(channelLimits.maxDurationLength)
            .setRequired(true),
        )
        .addChannelOption(textChannel)
        .addStringOption(channelReason);
    },
  },
  lock: {
    name: 'lock',
    description: 'Deny sending and thread permissions for @everyone (Manage Roles)',
    permissions: PermissionFlagsBits.ManageRoles,
    usage: 'lock [reason]',
    kind: 'channel',
    action: 'lock',
    options: (builder) => {
      builder.addChannelOption(postingChannel).addStringOption(channelReason);
    },
  },
  unlock: {
    name: 'unlock',
    description: 'Restore the saved @everyone permissions (Manage Roles)',
    permissions: PermissionFlagsBits.ManageRoles,
    usage: 'unlock [reason]',
    kind: 'channel',
    action: 'unlock',
    options: (builder) => {
      builder.addChannelOption(postingChannel).addStringOption(channelReason);
    },
  },
} as const satisfies Record<string, ModerationCommandSpec>;

/** Every moderation command, member ones first. */
export const moderationCommandSpecs = [
  ...Object.values(memberCommandSpecs),
  ...Object.values(channelCommandSpecs),
] as readonly ModerationCommandSpec[];
