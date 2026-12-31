import { Command } from '@sapphire/framework';
import {
  type AutocompleteInteraction,
  ChannelType,
  type ChatInputCommandInteraction,
  PermissionFlagsBits,
} from 'discord.js';
import { escalationActions, gateAgeActions, messageLogsModes } from '../../db/schema.js';
import {
  aiChatAddCommand,
  aiChatBypassCommand,
  aiChatContextCommand,
  aiChatPromptCommand,
  aiChatRemoveCommand,
  aiChatServerInfoCommand,
  aiChatSetCommand,
} from '../../features/ai-chat/settings-command.js';
import { quarantineRefusal } from '../../features/antinuke/store.js';
import { appealsClearCommand, appealsSetCommand } from '../../features/appeals/settings-command.js';
import { jackpotClearCommand, jackpotSetCommand } from '../../features/gamba/jackpot-command.js';
import { gateLimits } from '../../features/gate/index.js';
import {
  gateAgeCommand,
  gateClearCommand,
  gateSetCommand,
} from '../../features/gate/settings-command.js';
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
  honeypotClearCommand,
  honeypotNameSuggestions,
  honeypotRenameCommand,
  honeypotRotateCommand,
  honeypotSetCommand,
} from '../../features/honeypot/index.js';
import { serverOnly } from '../../features/install/index.js';
import { logKinds } from '../../features/logs/index.js';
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
  autoroleAddCommand,
  autoroleRemoveCommand,
} from '../../features/settings/autorole-command.js';
import type { SettingsHandler } from '../../features/settings/deps.js';
import {
  gamesAddCommand,
  gamesRemoveCommand,
  gamesResetCommand,
} from '../../features/settings/games-command.js';
import {
  decodeSettingsSection,
  messageLogsChoiceNames,
  settingsCard,
  settingsNeedsManageServer,
  settingsSections,
} from '../../features/settings/index.js';
import {
  logsClearCommand,
  logsJoinsCommand,
  logsMessagesCommand,
  logsSetCommand,
} from '../../features/settings/logs-command.js';
import { defaultPrefix, prefixRules } from '../../features/settings/prefix.js';
import { prefixClearCommand, prefixSetCommand } from '../../features/settings/prefix-command.js';
import { buildSettingsView } from '../../features/settings/view.js';
import { minPrice, shopRoles } from '../../features/shop/config.js';
import { shopAddCommand, shopRemoveCommand } from '../../features/shop/settings-command.js';
import { cardReply, errorReply } from '../../features/ui/index.js';

/**
 * Every `/settings <group> <subcommand>` handler, by the names registered below. `show` (no
 * group) and `import dyno` (its own permission checks) are dispatched in `chatInputRun`.
 * `test/settings-registration.test.ts` compares the two.
 */
export const handlers: Record<string, Record<string, SettingsHandler>> = {
  logs: {
    set: logsSetCommand,
    clear: logsClearCommand,
    messages: logsMessagesCommand,
    joins: logsJoinsCommand,
  },
  moderation: { dm: moderationDmCommand },
  escalation: { add: escalationAddCommand, remove: escalationRemoveCommand },
  appeals: { set: appealsSetCommand, clear: appealsClearCommand },
  autorole: { add: autoroleAddCommand, remove: autoroleRemoveCommand },
  alwaysrole: { add: alwaysRoleAddCommand, remove: alwaysRoleRemoveCommand },
  prefix: { set: prefixSetCommand, clear: prefixClearCommand },
  jackpot: { set: jackpotSetCommand, clear: jackpotClearCommand },
  shop: { add: shopAddCommand, remove: shopRemoveCommand },
  games: { add: gamesAddCommand, remove: gamesRemoveCommand, reset: gamesResetCommand },
  aichat: {
    set: aiChatSetCommand,
    add: aiChatAddCommand,
    remove: aiChatRemoveCommand,
    context: aiChatContextCommand,
    serverinfo: aiChatServerInfoCommand,
    prompt: aiChatPromptCommand,
    bypass: aiChatBypassCommand,
  },
  honeypot: {
    set: honeypotSetCommand,
    clear: honeypotClearCommand,
    rename: honeypotRenameCommand,
    rotate: honeypotRotateCommand,
  },
  gate: { set: gateSetCommand, age: gateAgeCommand, clear: gateClearCommand },
  halloffame: {
    set: hallSetCommand,
    threshold: hallThresholdCommand,
    clear: hallClearCommand,
    allow: hallAllowCommand,
    disallow: hallDisallowCommand,
  },
  giveaways: {
    set: giveawaysSetCommand,
    clear: giveawaysClearCommand,
    block: giveawaysBlockCommand,
    unblock: giveawaysUnblockCommand,
    blocked: giveawaysBlockedCommand,
  },
};

/** The handler of a group's subcommand; own keys only, so no inherited name ever matches. */
function handler(group: string | null, sub: string): SettingsHandler | undefined {
  if (group === null || !Object.hasOwn(handlers, group)) return undefined;
  const subs = handlers[group] as Record<string, SettingsHandler>;
  return Object.hasOwn(subs, sub) ? subs[sub] : undefined;
}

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
            )
            .addSubcommand((sub) =>
              sub
                .setName('joins')
                .setDescription('Log joins and leaves in the mod log (default: off)')
                .addBooleanOption((o) =>
                  o.setName('enabled').setDescription('On or off').setRequired(true),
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
            .setName('shop')
            .setDescription('Roles members buy with coins in /shop')
            .addSubcommand((sub) =>
              sub
                .setName('add')
                .setDescription('Sell a role, or change its price and duration')
                .addRoleOption(roleOption)
                .addIntegerOption((o) =>
                  o
                    .setName('price')
                    .setDescription(`Coins it costs (at least ${minPrice})`)
                    .setRequired(true)
                    .setMinValue(minPrice)
                    .setMaxValue(shopRoles.maxPrice),
                )
                .addStringOption((o) =>
                  o
                    .setName('duration')
                    .setDescription('How long it lasts, like 30d or 2w (empty: for good)')
                    .setMaxLength(memberLimits.durationLength),
                ),
            )
            .addSubcommand((sub) =>
              sub
                .setName('remove')
                .setDescription('Stop selling a role (buyers keep their time)')
                .addRoleOption(roleOption),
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
                .setName('serverinfo')
                .setDescription('Let questions look up members, roles, channels and coin stats')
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
    // The import checks its own permissions and is refused in a quarantine by its own rules.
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
    if (!group && sub === 'show') return this.show(interaction);
    const run = handler(group, sub);
    if (!run) return interaction.reply(errorReply('Unknown subcommand.'));
    return run(interaction, { db: this.container.db, logger: this.container.logger });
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
