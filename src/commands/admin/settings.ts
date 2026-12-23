import { Command } from '@sapphire/framework';
import {
  type AutocompleteInteraction,
  ChannelType,
  type ChatInputCommandInteraction,
  type GuildMember,
  MessageFlags,
  PermissionFlagsBits,
  type Role,
} from 'discord.js';
import {
  type AutoRoleTarget,
  escalationActions,
  gateAgeActions,
  messageLogsModes,
} from '../../db/schema.js';
import {
  aiChatAddCommand,
  aiChatBypassCommand,
  aiChatContextCommand,
  aiChatPromptCommand,
  aiChatRemoveCommand,
  aiChatSetCommand,
} from '../../features/ai-chat/settings-command.js';
import { quarantineRefusal } from '../../features/antinuke/store.js';
import { appealsClearCommand, appealsSetCommand } from '../../features/appeals/settings.js';
import { gateLimits, gateRoleTaken } from '../../features/gate/index.js';
import { gateAgeCommand, gateClearCommand, gateSetCommand } from '../../features/gate/settings.js';
import {
  giveawaysBlockCommand,
  giveawaysBlockedCommand,
  giveawaysClearCommand,
  giveawaysSetCommand,
  giveawaysUnblockCommand,
} from '../../features/giveaways/settings-command.js';
import {
  hallAllowChannelTypes,
  hallAllowCommand,
  hallChannelTypes,
  hallClearCommand,
  hallDisallowCommand,
  hallOfFame,
  hallSetCommand,
  hallThresholdCommand,
} from '../../features/halloffame/index.js';
import {
  channelNameMax,
  clearHoneypot,
  deleteCard,
  ensureCard,
  honeypot,
  honeypotAlreadySet,
  honeypotCardCheckFailed,
  honeypotChannelProblem,
  honeypotClearedReply,
  honeypotConflict,
  honeypotNameSuggestions,
  honeypotNaming,
  honeypotNeedsBanMembers,
  honeypotNotSet,
  honeypotPostFailed,
  honeypotRenameCommand,
  honeypotReposted,
  honeypotRotateCommand,
  honeypotRotationStopped,
  honeypotSetReply,
  honeypotTaken,
  honeypotWarningCard,
  isHoneypotChannel,
  setHoneypot,
} from '../../features/honeypot/index.js';
import { serverOnly } from '../../features/install/index.js';
import {
  type ConfigEvent,
  configLogCard,
  type LogKind,
  logConfig,
  logKinds,
  sendLog,
} from '../../features/logs/index.js';
import {
  dynoImportCommand,
  escalationAddCommand,
  escalationLimits,
  escalationRemoveCommand,
  memberLimits,
  moderationDmCommand,
} from '../../features/moderation/index.js';
import { alwaysRoleAddCommand, alwaysRoleRemoveCommand } from '../../features/roles/index.js';
import {
  addGameChannel,
  clearGameChannels,
  gameChannels,
  removeGameChannel,
} from '../../features/settings/game-channels.js';
import {
  botFacts,
  decodeSettingsSection,
  messageLogsChoiceNames,
  roleFacts,
  settingsCard,
  settingsNeedsManageServer,
  settingsSections,
  validateAutoRole,
} from '../../features/settings/index.js';
import {
  type LogRoute,
  updateLogDestination,
  updateMessageLogging,
} from '../../features/settings/log-settings.js';
import { defaultPrefix, prefixRules } from '../../features/settings/prefix.js';
import { prefixClearCommand, prefixSetCommand } from '../../features/settings/prefix-command.js';
import {
  addAutoRole,
  jackpotRoleId,
  removeAutoRole,
  setJackpotRole,
  setLogChannel,
} from '../../features/settings/store.js';
import { buildSettingsView } from '../../features/settings/view.js';
import { accents, card, cardReply, errorReply } from '../../features/ui/index.js';

const targetLabel: Record<AutoRoleTarget, string> = { member: 'members', bot: 'bots' };

export class SettingsCommand extends Command {
  public constructor(context: Command.LoaderContext) {
    super(context, { name: 'settings', description: 'Configure the bot (admins)' });
  }

  public override registerApplicationCommands(registry: Command.Registry) {
    const warningsOption = (o: import('discord.js').SlashCommandIntegerOption) =>
      o
        .setName('warnings')
        .setDescription('The number of active warnings')
        .setRequired(true)
        .setMinValue(escalationLimits.minWarnings)
        .setMaxValue(escalationLimits.maxWarnings);
    const typeOption = (o: import('discord.js').SlashCommandStringOption) =>
      o
        .setName('type')
        .setDescription('Which log')
        .setRequired(true)
        .addChoices(...logKinds.map((k) => ({ name: k, value: k })));
    const setTypeOption = (o: import('discord.js').SlashCommandStringOption) =>
      typeOption(o)
        .setDescription('Which log (all: every log in this channel)')
        .addChoices({ name: 'all', value: 'all' });

    const gameChannelOption = (o: import('discord.js').SlashCommandChannelOption) =>
      o
        .setName('channel')
        .setDescription('The channel')
        .setRequired(true)
        .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement);

    const aiChatChannelOption = (o: import('discord.js').SlashCommandChannelOption) =>
      o
        .setName('channel')
        .setDescription('The channel (a forum counts for its posts)')
        .setRequired(true)
        .addChannelTypes(
          ChannelType.GuildText,
          ChannelType.GuildAnnouncement,
          ChannelType.GuildForum,
          ChannelType.GuildVoice,
          ChannelType.GuildStageVoice,
        );

    const roleOption = (o: import('discord.js').SlashCommandRoleOption) =>
      o.setName('role').setDescription('The role').setRequired(true);
    const targetOption = (o: import('discord.js').SlashCommandStringOption) =>
      o
        .setName('target')
        .setDescription('Who gets it (default: members)')
        .addChoices({ name: 'members', value: 'member' }, { name: 'bots', value: 'bot' });

    const hallChannelOption = (o: import('discord.js').SlashCommandChannelOption) =>
      o
        .setName('channel')
        .setDescription('One channel (leave empty to pick several at once)')
        .addChannelTypes(...hallAllowChannelTypes);

    registry.registerChatInputCommand((builder) =>
      builder
        .setName(this.name)
        .setDescription(this.description)
        .setIntegrationTypes(...serverOnly.integrationTypes)
        .setContexts(...serverOnly.contexts)
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
        .addSubcommand((sub) =>
          sub
            .setName('show')
            .setDescription('Show the current settings: an overview, or one section')
            .addStringOption((o) =>
              o
                .setName('section')
                .setDescription('Open one section instead of the overview')
                .addChoices(settingsSections.map(({ id, label }) => ({ name: label, value: id }))),
            ),
        )
        .addSubcommandGroup((group) =>
          group
            .setName('import')
            .setDescription('Bring moderation history into Tincazz')
            .addSubcommand((sub) =>
              sub
                .setName('dyno')
                .setDescription('Preview or import legacy Dyno moderation cases')
                .addChannelOption(gameChannelOption)
                .addBooleanOption((o) =>
                  o.setName('dry-run').setDescription('Preview without saving (default: true)'),
                )
                .addStringOption((o) =>
                  o
                    .setName('before')
                    .setDescription('Continue before this message ID from the previous report')
                    .setMinLength(memberLimits.minIdLength)
                    .setMaxLength(memberLimits.maxIdLength),
                ),
            ),
        )
        .addSubcommandGroup((group) =>
          group
            .setName('logs')
            .setDescription('Log channels')
            .addSubcommand((sub) =>
              sub
                .setName('set')
                .setDescription('Send a log, or all of them, to a channel')
                .addStringOption(setTypeOption)
                .addChannelOption((o) =>
                  o
                    .setName('channel')
                    .setDescription('The channel')
                    .setRequired(true)
                    .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement),
                ),
            )
            .addSubcommand((sub) =>
              sub.setName('clear').setDescription('Stop sending a log').addStringOption(typeOption),
            )
            .addSubcommand((sub) =>
              sub
                .setName('messages')
                .setDescription('Choose what the mod log records about message edits and deletions')
                .addStringOption((o) =>
                  o
                    .setName('mode')
                    .setDescription(
                      'Off, deleted messages without text, or edits and deletions with text',
                    )
                    .setRequired(true)
                    .addChoices(
                      ...messageLogsModes.map((mode) => ({
                        name: messageLogsChoiceNames[mode],
                        value: mode,
                      })),
                    ),
                ),
            ),
        )
        .addSubcommandGroup((group) =>
          group
            .setName('moderation')
            .setDescription('How the moderation commands treat members')
            .addSubcommand((sub) =>
              sub
                .setName('dm')
                .setDescription(
                  'Whether the moderation commands DM punished members, and with the reason (default: on)',
                )
                .addBooleanOption((o) =>
                  o
                    .setName('notify')
                    .setDescription('DM warned, timed out, kicked or banned members'),
                )
                .addBooleanOption((o) =>
                  o.setName('include-reason').setDescription('Put the case reason in the DM'),
                ),
            ),
        )
        .addSubcommandGroup((group) =>
          group
            .setName('escalation')
            .setDescription('What staff warnings lead to')
            .addSubcommand((sub) =>
              sub
                .setName('add')
                .setDescription('At a number of active warnings, also time out, kick or ban')
                .addIntegerOption(warningsOption)
                .addStringOption((o) =>
                  o
                    .setName('action')
                    .setDescription('What a warning reaching that count also does')
                    .setRequired(true)
                    .addChoices(...escalationActions.map((value) => ({ name: value, value }))),
                )
                .addStringOption((o) =>
                  o
                    .setName('duration')
                    .setDescription(
                      'Timeout length (required, up to 28d) or ban length (optional: permanent)',
                    )
                    .setMaxLength(memberLimits.durationLength),
                ),
            )
            .addSubcommand((sub) =>
              sub
                .setName('remove')
                .setDescription('Remove the rule at a number of active warnings')
                .addIntegerOption(warningsOption),
            ),
        )
        .addSubcommandGroup((group) =>
          group
            .setName('appeals')
            .setDescription('Ban appeals from the ban DM')
            .addSubcommand((sub) =>
              sub
                .setName('set')
                .setDescription('Post ban appeals in a staff-only channel (turns appeals on)')
                .addChannelOption((o) =>
                  o
                    .setName('channel')
                    .setDescription('A channel @everyone cannot read')
                    .setRequired(true)
                    .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement),
                )
                .addRoleOption((o) =>
                  o
                    .setName('ping-role')
                    .setDescription('A mentionable role pinged for each appeal'),
                ),
            )
            .addSubcommand((sub) =>
              sub
                .setName('clear')
                .setDescription('Turn ban appeals off (open ones can still be decided)'),
            ),
        )
        .addSubcommandGroup((group) =>
          group
            .setName('autorole')
            .setDescription('Roles given to new joiners')
            .addSubcommand((sub) =>
              sub
                .setName('add')
                .setDescription('Give a role to new joiners')
                .addRoleOption(roleOption)
                .addStringOption(targetOption),
            )
            .addSubcommand((sub) =>
              sub
                .setName('remove')
                .setDescription('Stop giving a role to new joiners')
                .addRoleOption(roleOption)
                .addStringOption(targetOption),
            ),
        )
        .addSubcommandGroup((group) =>
          group
            .setName('alwaysrole')
            .setDescription('Roles every member must have')
            .addSubcommand((sub) =>
              sub
                .setName('add')
                .setDescription('Give a role to every member and give it back if removed')
                .addRoleOption(roleOption),
            )
            .addSubcommand((sub) =>
              sub
                .setName('remove')
                .setDescription('Stop enforcing a role (members keep it)')
                .addRoleOption(roleOption),
            ),
        )
        .addSubcommandGroup((group) =>
          group
            .setName('prefix')
            .setDescription(`What prefix commands start with here (default: ${defaultPrefix()})`)
            .addSubcommand((sub) =>
              sub
                .setName('set')
                .setDescription('Use another prefix for prefix commands in this server')
                .addStringOption((o) =>
                  o
                    .setName('prefix')
                    .setDescription(
                      'Like ! or t! (letters, digits and symbols, ending in a symbol)',
                    )
                    .setRequired(true)
                    .setMaxLength(prefixRules.maxLength + 10),
                ),
            )
            .addSubcommand((sub) =>
              sub.setName('clear').setDescription('Go back to the default prefix'),
            ),
        )
        .addSubcommandGroup((group) =>
          group
            .setName('jackpot')
            .setDescription('The role a gamba jackpot gives')
            .addSubcommand((sub) =>
              sub
                .setName('set')
                .setDescription('Give this role to gamba jackpot winners')
                .addRoleOption(roleOption),
            )
            .addSubcommand((sub) =>
              sub.setName('clear').setDescription('Stop giving a role for gamba jackpots'),
            ),
        )
        .addSubcommandGroup((group) =>
          group
            .setName('games')
            .setDescription('Where gamba, coinflip and dice can be played (default: everywhere)')
            .addSubcommand((sub) =>
              sub
                .setName('add')
                .setDescription('Allow the games in a channel (limits them to the listed channels)')
                .addChannelOption(gameChannelOption),
            )
            .addSubcommand((sub) =>
              sub
                .setName('remove')
                .setDescription('Remove an allowed game channel (removing the last pauses games)')
                .addChannelOption(gameChannelOption),
            )
            .addSubcommand((sub) =>
              sub.setName('reset').setDescription('Allow the games in every channel again'),
            ),
        )
        .addSubcommandGroup((group) =>
          group
            .setName('aichat')
            .setDescription('Answer questions when the bot is @-mentioned (off by default)')
            .addSubcommand((sub) =>
              sub
                .setName('set')
                .setDescription('Turn AI chat on or off for this server')
                .addBooleanOption((o) =>
                  o.setName('enabled').setDescription('On or off').setRequired(true),
                ),
            )
            .addSubcommand((sub) =>
              sub
                .setName('add')
                .setDescription('Limit AI chat to a channel (with none listed: every channel)')
                .addChannelOption(aiChatChannelOption),
            )
            .addSubcommand((sub) =>
              sub
                .setName('remove')
                .setDescription('Remove a channel from the AI chat list')
                .addChannelOption(aiChatChannelOption),
            )
            .addSubcommand((sub) =>
              sub
                .setName('context')
                .setDescription('Let questions about the conversation read the last few messages')
                .addBooleanOption((o) =>
                  o.setName('enabled').setDescription('On or off').setRequired(true),
                ),
            )
            .addSubcommand((sub) =>
              sub
                .setName('prompt')
                .setDescription('Write the instructions that shape how the bot answers here'),
            )
            .addSubcommand((sub) =>
              sub
                .setName('bypass')
                .setDescription('Let a role use AI chat in every channel (no role: clear it)')
                .addRoleOption((o) =>
                  o.setName('role').setDescription('Members with this role are answered anywhere'),
                ),
            ),
        )
        .addSubcommandGroup((group) =>
          group
            .setName('honeypot')
            .setDescription('The channel that softbans spam bots')
            .addSubcommand((sub) =>
              sub
                .setName('set')
                .setDescription('Make a channel the honeypot (posts the warning card there)')
                .addChannelOption(gameChannelOption),
            )
            .addSubcommand((sub) =>
              sub.setName('clear').setDescription('Stop using a honeypot channel'),
            )
            .addSubcommand((sub) =>
              sub
                .setName('rename')
                .setDescription('Rename the honeypot now (no name: one from the list)')
                .addStringOption((o) =>
                  o
                    .setName('name')
                    .setDescription('The new channel name (suggestions come from the list)')
                    .setMaxLength(channelNameMax)
                    .setAutocomplete(true),
                ),
            )
            .addSubcommand((sub) =>
              sub
                .setName('rotate')
                .setDescription('Give the honeypot a new name from the list on a schedule')
                .addStringOption((o) =>
                  o
                    .setName('every')
                    .setDescription('How often')
                    .setRequired(true)
                    .addChoices(
                      { name: 'off', value: 'off' },
                      { name: 'daily', value: 'daily' },
                      { name: 'weekly', value: 'weekly' },
                    ),
                ),
            ),
        )
        .addSubcommandGroup((group) =>
          group
            .setName('gate')
            .setDescription('The join gate: a Verify button that gives a role, and an age check')
            .addSubcommand((sub) =>
              sub
                .setName('set')
                .setDescription('Post a Verify panel in a channel that gives a role')
                .addChannelOption((o) =>
                  o
                    .setName('channel')
                    .setDescription(
                      'Where new members find the panel (they must be able to see it)',
                    )
                    .setRequired(true)
                    .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement),
                )
                .addRoleOption((o) =>
                  o
                    .setName('role')
                    .setDescription('The role Verify gives (no moderator permissions)')
                    .setRequired(true),
                ),
            )
            .addSubcommand((sub) =>
              sub
                .setName('age')
                .setDescription('Kick or refuse accounts younger than a number of days (0: off)')
                .addIntegerOption((o) =>
                  o
                    .setName('days')
                    .setDescription(
                      `Minimum account age in days (0-${gateLimits.maxAgeDays}, 0 is off)`,
                    )
                    .setRequired(true)
                    .setMinValue(0)
                    .setMaxValue(gateLimits.maxAgeDays),
                )
                .addStringOption((o) =>
                  o
                    .setName('action')
                    .setDescription('kick: on join (default); block: refuse at the Verify button')
                    .addChoices(...gateAgeActions.map((value) => ({ name: value, value }))),
                ),
            )
            .addSubcommand((sub) =>
              sub.setName('clear').setDescription('Turn the join gate off (members keep the role)'),
            ),
        )
        .addSubcommandGroup((group) =>
          group
            .setName('halloffame')
            .setDescription('The channel that honours messages many people reacted to')
            .addSubcommand((sub) =>
              sub
                .setName('set')
                .setDescription('Post well-liked messages in a channel (posts an intro card there)')
                .addChannelOption((o) =>
                  o
                    .setName('channel')
                    .setDescription('The Hall of Fame channel')
                    .setRequired(true)
                    .addChannelTypes(...hallChannelTypes),
                )
                .addIntegerOption((o) =>
                  o
                    .setName('threshold')
                    .setDescription(
                      `Different people needed (${hallOfFame.minThreshold}-${hallOfFame.maxThreshold}, default ${hallOfFame.defaultThreshold})`,
                    )
                    .setMinValue(hallOfFame.minThreshold)
                    .setMaxValue(hallOfFame.maxThreshold),
                ),
            )
            .addSubcommand((sub) =>
              sub
                .setName('threshold')
                .setDescription(
                  'Change how many different people a message needs (not retroactive)',
                )
                .addIntegerOption((o) =>
                  o
                    .setName('count')
                    .setDescription(
                      `Different people needed (${hallOfFame.minThreshold}-${hallOfFame.maxThreshold})`,
                    )
                    .setRequired(true)
                    .setMinValue(hallOfFame.minThreshold)
                    .setMaxValue(hallOfFame.maxThreshold),
                ),
            )
            .addSubcommand((sub) =>
              sub
                .setName('clear')
                .setDescription('Stop posting to the Hall of Fame (existing posts stay)'),
            )
            .addSubcommand((sub) =>
              sub
                .setName('allow')
                .setDescription('Post messages from a channel or category')
                .addChannelOption(hallChannelOption),
            )
            .addSubcommand((sub) =>
              sub
                .setName('disallow')
                .setDescription('Stop posting messages from an allowed channel or category')
                .addChannelOption(hallChannelOption),
            ),
        )
        .addSubcommandGroup((group) =>
          group
            .setName('giveaways')
            .setDescription('Who hosts giveaways, who they ping, winner DMs and the blocklist')
            .addSubcommand((sub) =>
              sub
                .setName('set')
                .setDescription(
                  'Set the manager role, default ping role, winner DMs or loyalty bonus',
                )
                .addRoleOption((o) =>
                  o
                    .setName('manager-role')
                    .setDescription('Hosts and manages giveaways without Manage Messages'),
                )
                .addRoleOption((o) =>
                  o
                    .setName('ping-role')
                    .setDescription('Pinged by new giveaways unless the host picks another role'),
                )
                .addBooleanOption((o) =>
                  o.setName('dm-winners').setDescription('Also DM the winners (default: off)'),
                )
                .addBooleanOption((o) =>
                  o
                    .setName('loyalty')
                    .setDescription(
                      'Give new giveaways the loyalty bonus by default (default: off)',
                    ),
                ),
            )
            .addSubcommand((sub) =>
              sub
                .setName('clear')
                .setDescription('Clear the manager role or the default ping role')
                .addStringOption((o) =>
                  o
                    .setName('setting')
                    .setDescription('Which one')
                    .setRequired(true)
                    .addChoices(
                      { name: 'manager-role', value: 'manager-role' },
                      { name: 'ping-role', value: 'ping-role' },
                    ),
                ),
            )
            .addSubcommand((sub) =>
              sub
                .setName('block')
                .setDescription('Never let a member, or members with a role, enter or win')
                .addUserOption((o) => o.setName('user').setDescription('The member'))
                .addRoleOption((o) => o.setName('role').setDescription('The role')),
            )
            .addSubcommand((sub) =>
              sub
                .setName('unblock')
                .setDescription('Let a blocked member or role enter giveaways again')
                .addUserOption((o) => o.setName('user').setDescription('The member'))
                .addRoleOption((o) => o.setName('role').setDescription('The role')),
            )
            .addSubcommand((sub) =>
              sub.setName('blocked').setDescription('List the members and roles blocked'),
            ),
        ),
    );
  }

  /** Suggests names from the honeypot list for `/settings honeypot rename name:`. */
  public override async autocompleteRun(interaction: AutocompleteInteraction) {
    const focused = interaction.options.getFocused(true);
    const choices =
      interaction.options.getSubcommandGroup(false) === 'honeypot' && focused.name === 'name'
        ? honeypotNameSuggestions(String(focused.value))
        : [];
    // The interaction expires after 3 seconds and a late answer throws; nothing to tell anyone.
    await interaction
      .respond(choices.map((name) => ({ name, value: name })))
      .catch(() => undefined);
  }

  public override async chatInputRun(interaction: ChatInputCommandInteraction) {
    const group = interaction.options.getSubcommandGroup(false);
    const sub = interaction.options.getSubcommand();
    if (group === 'import' && sub === 'dyno')
      return dynoImportCommand(interaction, this.container.db);
    // The default member permission can be widened in Server Settings -> Integrations.
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
      return interaction.reply(errorReply(settingsNeedsManageServer));
    }
    // Reading the settings stays open; changing them is a staff action.
    const quarantined =
      (group === null && sub === 'show') || (group === 'giveaways' && sub === 'blocked')
        ? undefined
        : quarantineRefusal(this.container.db, interaction.guildId as string, interaction.user.id);
    if (quarantined) return interaction.reply(errorReply(quarantined));
    if (group === 'logs' && sub === 'set') return this.logsSet(interaction);
    if (group === 'logs' && sub === 'clear') return this.logsClear(interaction);
    if (group === 'logs' && sub === 'messages') return this.logsMessages(interaction);
    if (group === 'moderation' && sub === 'dm') {
      return moderationDmCommand(interaction, this.container.db);
    }
    if (group === 'escalation' && sub === 'add') {
      return escalationAddCommand(interaction, this.container.db);
    }
    if (group === 'escalation' && sub === 'remove') {
      return escalationRemoveCommand(interaction, this.container.db);
    }
    if (group === 'appeals') {
      const deps = { db: this.container.db };
      if (sub === 'set') return appealsSetCommand(interaction, deps);
      if (sub === 'clear') return appealsClearCommand(interaction, deps);
    }
    if (group === 'autorole' && sub === 'add') return this.autoroleAdd(interaction);
    if (group === 'autorole' && sub === 'remove') return this.autoroleRemove(interaction);
    if (group === 'alwaysrole') {
      const deps = { db: this.container.db };
      if (sub === 'add') return alwaysRoleAddCommand(interaction, deps);
      if (sub === 'remove') return alwaysRoleRemoveCommand(interaction, deps);
    }
    if (group === 'prefix' && sub === 'set') {
      return prefixSetCommand(interaction, this.container.db);
    }
    if (group === 'prefix' && sub === 'clear') {
      return prefixClearCommand(interaction, this.container.db);
    }
    if (group === 'jackpot' && sub === 'set') return this.jackpotSet(interaction);
    if (group === 'jackpot' && sub === 'clear') return this.jackpotClear(interaction);
    if (group === 'games' && sub === 'add') return this.gamesAllow(interaction);
    if (group === 'games' && sub === 'remove') return this.gamesRemove(interaction);
    if (group === 'games' && sub === 'reset') return this.gamesReset(interaction);
    if (group === 'aichat') {
      if (sub === 'set') return aiChatSetCommand(interaction, this.container.db);
      if (sub === 'add') return aiChatAddCommand(interaction, this.container.db);
      if (sub === 'remove') return aiChatRemoveCommand(interaction, this.container.db);
      if (sub === 'context') return aiChatContextCommand(interaction, this.container.db);
      if (sub === 'prompt') return aiChatPromptCommand(interaction, this.container.db);
      if (sub === 'bypass') return aiChatBypassCommand(interaction, this.container.db);
    }
    if (group === 'honeypot' && sub === 'set') return this.honeypotSet(interaction);
    if (group === 'honeypot' && sub === 'clear') return this.honeypotClear(interaction);
    if (group === 'honeypot' && sub === 'rename') {
      return honeypotRenameCommand(interaction, { db: this.container.db });
    }
    if (group === 'honeypot' && sub === 'rotate') {
      return honeypotRotateCommand(interaction, { db: this.container.db });
    }
    if (group === 'gate') {
      const deps = { db: this.container.db };
      if (sub === 'set') return gateSetCommand(interaction, deps);
      if (sub === 'age') return gateAgeCommand(interaction, deps);
      if (sub === 'clear') return gateClearCommand(interaction, deps);
    }
    if (group === 'halloffame') {
      const deps = { db: this.container.db, logger: this.container.logger };
      if (sub === 'set') return hallSetCommand(interaction, deps);
      if (sub === 'threshold') return hallThresholdCommand(interaction, deps);
      if (sub === 'clear') return hallClearCommand(interaction, deps);
      if (sub === 'allow') return hallAllowCommand(interaction, deps);
      if (sub === 'disallow') return hallDisallowCommand(interaction, deps);
    }
    if (group === 'giveaways') {
      const { db } = this.container;
      if (sub === 'set') return giveawaysSetCommand(interaction, db);
      if (sub === 'clear') return giveawaysClearCommand(interaction, db);
      if (sub === 'block') return giveawaysBlockCommand(interaction, db);
      if (sub === 'unblock') return giveawaysUnblockCommand(interaction, db);
      if (sub === 'blocked') return giveawaysBlockedCommand(interaction, db);
    }
    if (!group && sub === 'show') return this.show(interaction);
    return interaction.reply(errorReply('Unknown subcommand.'));
  }

  private async logsSet(interaction: ChatInputCommandInteraction) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const route = interaction.options.getString('type', true) as LogRoute;
    const channel = interaction.options.getChannel('channel', true);
    const result = await updateLogDestination(
      {
        db: this.container.db,
        getGuild: () => interaction.guild,
        manageServerText: settingsNeedsManageServer,
        actorId: interaction.user.id,
      },
      route,
      channel.id,
      (message) => this.container.logger.warn(message),
    );
    return interaction.editReply(
      cardReply(card(result.ok ? accents.brand : accents.error, result.text)),
    );
  }

  private async logsClear(interaction: ChatInputCommandInteraction) {
    const kind = interaction.options.getString('type', true) as LogKind;
    const guildId = interaction.guildId as string;
    const now = Date.now();
    const previous = setLogChannel(this.container.db, guildId, kind, null, now);
    if (!previous) {
      return interaction.reply(errorReply(`The ${kind} log isn't set.`));
    }

    const event: ConfigEvent = {
      type: 'log_channel_cleared',
      actorId: interaction.user.id,
      kind,
      fromChannelId: previous,
    };
    if (kind === 'config') {
      // The old config destination is the only one that should receive its own clear notice.
      void sendLog(previous, configLogCard(event, now));
    } else {
      void logConfig(guildId, event, now);
    }
    return interaction.reply(
      cardReply(card(accents.brand, `Cleared the ${kind} log.`), { ephemeral: true }),
    );
  }

  private async logsMessages(interaction: ChatInputCommandInteraction) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const result = await updateMessageLogging(
      {
        db: this.container.db,
        getGuild: () => interaction.guild,
        manageServerText: settingsNeedsManageServer,
        actorId: interaction.user.id,
      },
      interaction.options.getString('mode', true),
    );
    return interaction.editReply(
      cardReply(card(result.ok ? accents.brand : accents.error, result.text)),
    );
  }

  private autoroleArgs(interaction: ChatInputCommandInteraction) {
    const role = interaction.options.getRole('role', true) as Role;
    const target = (interaction.options.getString('target') ?? 'member') as AutoRoleTarget;
    return { role, target, label: targetLabel[target], guildId: interaction.guildId as string };
  }

  private async autoroleAdd(interaction: ChatInputCommandInteraction) {
    const { role, target, label, guildId } = this.autoroleArgs(interaction);
    const guild = interaction.guild as NonNullable<typeof interaction.guild>;
    const invoker = interaction.member as GuildMember;
    const problem =
      validateAutoRole(roleFacts(role), botFacts(guild), {
        highest: invoker.roles.highest.position,
        isOwner: guild.ownerId === interaction.user.id,
      }) ?? gateRoleTaken(this.container.db, guildId, role.id, 'an auto-role');
    if (problem) return interaction.reply(errorReply(problem));

    const now = Date.now();
    const result = addAutoRole(this.container.db, guildId, role.id, target, now);
    if (result === 'exists') {
      return interaction.reply(errorReply(`<@&${role.id}> is already an auto-role for ${label}.`));
    }
    if (result === 'full') {
      return interaction.reply(errorReply(`You can have at most 10 auto-roles for ${label}.`));
    }
    void logConfig(
      guildId,
      { type: 'autorole_added', actorId: interaction.user.id, roleId: role.id, target },
      now,
    );
    return interaction.reply(
      cardReply(card(accents.brand, `New ${label} will get <@&${role.id}>.`), { ephemeral: true }),
    );
  }

  private async autoroleRemove(interaction: ChatInputCommandInteraction) {
    const { role, target, label, guildId } = this.autoroleArgs(interaction);
    if (!removeAutoRole(this.container.db, guildId, role.id, target)) {
      return interaction.reply(errorReply(`<@&${role.id}> isn't an auto-role for ${label}.`));
    }
    void logConfig(guildId, {
      type: 'autorole_removed',
      actorId: interaction.user.id,
      roleId: role.id,
      target,
    });
    return interaction.reply(
      cardReply(card(accents.brand, `<@&${role.id}> is no longer given to new ${label}.`), {
        ephemeral: true,
      }),
    );
  }

  private async jackpotSet(interaction: ChatInputCommandInteraction) {
    const role = interaction.options.getRole('role', true) as Role;
    const guildId = interaction.guildId as string;
    const guild = interaction.guild as NonNullable<typeof interaction.guild>;
    const invoker = interaction.member as GuildMember;
    const problem =
      validateAutoRole(roleFacts(role), botFacts(guild), {
        highest: invoker.roles.highest.position,
        isOwner: guild.ownerId === interaction.user.id,
      }) ?? gateRoleTaken(this.container.db, guildId, role.id, 'the jackpot role');
    if (problem) return interaction.reply(errorReply(problem));
    const previousRoleId = jackpotRoleId(this.container.db, guildId);
    if (previousRoleId === role.id) {
      return interaction.reply(errorReply(`<@&${role.id}> is already the jackpot role.`));
    }
    const now = Date.now();
    setJackpotRole(this.container.db, guildId, role.id, now);
    void logConfig(
      guildId,
      { type: 'jackpot_role_set', actorId: interaction.user.id, roleId: role.id, previousRoleId },
      now,
    );
    return interaction.reply(
      cardReply(card(accents.brand, `Gamba jackpot winners will get <@&${role.id}>.`), {
        ephemeral: true,
      }),
    );
  }

  private async jackpotClear(interaction: ChatInputCommandInteraction) {
    const guildId = interaction.guildId as string;
    const now = Date.now();
    const previous = setJackpotRole(this.container.db, guildId, null, now);
    if (previous === undefined) {
      return interaction.reply(errorReply("The jackpot role isn't set."));
    }
    void logConfig(
      guildId,
      { type: 'jackpot_role_cleared', actorId: interaction.user.id, roleId: previous },
      now,
    );
    return interaction.reply(
      cardReply(card(accents.brand, 'Gamba jackpots no longer give a role.'), { ephemeral: true }),
    );
  }

  private async gamesAllow(interaction: ChatInputCommandInteraction) {
    const channel = interaction.options.getChannel('channel', true);
    const guildId = interaction.guildId as string;
    if (isHoneypotChannel(this.container.db, guildId, channel.id)) {
      return interaction.reply(errorReply(honeypotTaken(channel.id, 'a game channel')));
    }
    const now = Date.now();
    const result = addGameChannel(this.container.db, guildId, channel.id, now);
    if (result === 'exists') {
      return interaction.reply(errorReply(`<#${channel.id}> is already a game channel.`));
    }
    if (result === 'full') {
      return interaction.reply(errorReply('You can list at most 25 game channels.'));
    }
    void logConfig(
      guildId,
      { type: 'game_channel_allowed', actorId: interaction.user.id, channelId: channel.id },
      now,
    );
    return interaction.reply(
      cardReply(
        card(
          accents.brand,
          `Games are now limited to ${gameChannels(this.container.db, guildId)
            .map((id) => `<#${id}>`)
            .join(', ')}.`,
        ),
        { ephemeral: true },
      ),
    );
  }

  private async gamesRemove(interaction: ChatInputCommandInteraction) {
    const channel = interaction.options.getChannel('channel', true);
    const guildId = interaction.guildId as string;
    if (!removeGameChannel(this.container.db, guildId, channel.id)) {
      return interaction.reply(errorReply(`<#${channel.id}> isn't a game channel.`));
    }
    void logConfig(guildId, {
      type: 'game_channel_removed',
      actorId: interaction.user.id,
      channelId: channel.id,
    });
    const left = gameChannels(this.container.db, guildId);
    const text =
      left.length === 0
        ? `Removed <#${channel.id}>. Games are paused until you add a channel with \`/settings games add\` or use \`/settings games reset\`.`
        : `Removed <#${channel.id}>. Games are limited to ${left.map((id) => `<#${id}>`).join(', ')}.`;
    return interaction.reply(cardReply(card(accents.brand, text), { ephemeral: true }));
  }

  private async gamesReset(interaction: ChatInputCommandInteraction) {
    const guildId = interaction.guildId as string;
    const now = Date.now();
    if (!clearGameChannels(this.container.db, guildId, now)) {
      return interaction.reply(errorReply('Games are already allowed in every channel.'));
    }
    void logConfig(guildId, { type: 'game_channels_reset', actorId: interaction.user.id }, now);
    return interaction.reply(
      cardReply(card(accents.brand, 'Games can be played in every channel again.'), {
        ephemeral: true,
      }),
    );
  }

  private async honeypotSet(interaction: ChatInputCommandInteraction) {
    const channel = interaction.options.getChannel('channel', true) as unknown as Parameters<
      typeof honeypotChannelProblem
    >[0] & { send(options: unknown): Promise<{ id: string }> };
    const guildId = interaction.guildId as string;
    const me = interaction.guild?.members.me as GuildMember;
    const db = this.container.db;
    // The honeypot softbans for staff, so it needs staff who could ban, checked on the member's
    // server-level permissions (`memberPermissions` includes the channel's overwrites).
    if (
      !interaction.inCachedGuild() ||
      !interaction.member.permissions.has(PermissionFlagsBits.BanMembers)
    ) {
      return interaction.reply(errorReply(honeypotNeedsBanMembers));
    }

    const conflict = honeypotConflict(db, guildId, channel.id);
    if (conflict) return interaction.reply(errorReply(conflict));
    const problem = honeypotChannelProblem(channel, me);
    if (problem) return interaction.reply(errorReply(problem));

    // Re-posting or posting the card can wait on a rate limit past the three seconds an
    // interaction gets to answer, so answer privately first and edit the result in.
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const answer = (accent: number, text: string) =>
      interaction.editReply(cardReply(card(accent, text)));
    const current = honeypot(db, guildId);
    if (current.channelId === channel.id) {
      // Through ensureCard so the re-post is serialized with the other card refreshes.
      const result = await ensureCard(guildId);
      if (result === 'reposted') {
        return answer(accents.brand, honeypotReposted(channel.id));
      }
      return answer(
        accents.error,
        result === 'failed' ? honeypotCardCheckFailed(channel.id) : honeypotAlreadySet(channel.id),
      );
    }

    let sent: { id: string };
    try {
      sent = await channel.send(
        cardReply(honeypotWarningCard(current.kicks, current.lastCaughtAt)),
      );
    } catch (error) {
      this.container.logger.warn(`Could not post the honeypot card in ${channel.id}`, error);
      return answer(accents.error, honeypotPostFailed(channel.id));
    }

    const finalConflict = honeypotConflict(db, guildId, channel.id);
    if (finalConflict) {
      void deleteCard(channel.id, sent.id);
      return answer(accents.error, finalConflict);
    }

    const now = Date.now();
    const wasRotating = honeypotNaming(db, guildId).rotation !== 'off';
    const previous = setHoneypot(db, guildId, channel.id, sent.id, now);
    // After the write, so the message delete listener sees a card that is no longer stored.
    // Before the reply, so a failed reply (an expired interaction) cannot orphan the old card.
    if (previous.channelId && previous.messageId) {
      void deleteCard(previous.channelId, previous.messageId);
    }
    void logConfig(
      guildId,
      {
        type: 'honeypot_set',
        actorId: interaction.user.id,
        fromChannelId: previous.channelId,
        toChannelId: channel.id,
      },
      now,
    );
    const setText = honeypotSetReply(channel.id);
    await answer(
      accents.brand,
      wasRotating && previous.channelId ? `${setText} ${honeypotRotationStopped}` : setText,
    );
  }

  private async honeypotClear(interaction: ChatInputCommandInteraction) {
    const guildId = interaction.guildId as string;
    const db = this.container.db;
    if (!honeypot(db, guildId).channelId) {
      return interaction.reply(errorReply(honeypotNotSet));
    }
    const now = Date.now();
    const wasRotating = honeypotNaming(db, guildId).rotation !== 'off';
    const previous = clearHoneypot(db, guildId, now);
    if (previous.channelId && previous.messageId) {
      void deleteCard(previous.channelId, previous.messageId);
    }
    if (previous.channelId) {
      void logConfig(
        guildId,
        {
          type: 'honeypot_cleared',
          actorId: interaction.user.id,
          fromChannelId: previous.channelId,
        },
        now,
      );
    }
    await interaction.reply(
      cardReply(
        card(
          accents.brand,
          wasRotating ? `${honeypotClearedReply} ${honeypotRotationStopped}` : honeypotClearedReply,
        ),
        { ephemeral: true },
      ),
    );
  }

  private async show(interaction: ChatInputCommandInteraction) {
    const view = buildSettingsView(
      this.container.db,
      interaction.guild,
      interaction.guildId as string,
    );
    const section = decodeSettingsSection(interaction.options.getString('section') ?? 'overview');
    return interaction.reply(cardReply(settingsCard(view, section), { ephemeral: true }));
  }
}
