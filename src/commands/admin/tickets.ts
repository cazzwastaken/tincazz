import { Command } from '@sapphire/framework';
import {
  type AutocompleteInteraction,
  ChannelType,
  type ChatInputCommandInteraction,
  PermissionFlagsBits,
  type SlashCommandIntegerOption,
  type SlashCommandStringOption,
} from 'discord.js';
import { quarantineRefusal } from '../../features/antinuke/store.js';
import { serverOnly } from '../../features/install/index.js';
import {
  categoryAddCommand,
  categoryEditCommand,
  categoryRemoveCommand,
  categoryRoleAddCommand,
  categoryRoleRemoveCommand,
  panelCreateCommand,
  panelDeleteCommand,
  panelEditCommand,
  panelListCommand,
  questionAddCommand,
  questionListCommand,
  questionRemoveCommand,
  type TicketCommandDeps,
  ticketAutoCloseCommand,
  ticketCategoryChoices,
  ticketLimitCommand,
  ticketLimits,
  ticketPanelChoices,
  ticketsNeedManageServer,
  ticketsSetupCommand,
  ticketTranscriptsCommand,
} from '../../features/tickets/index.js';
import { errorReply } from '../../features/ui/index.js';

type Run = (interaction: ChatInputCommandInteraction, deps: TicketCommandDeps) => Promise<unknown>;

/** Each subcommand by `group sub` (`sub` alone at the top level). */
const runs: Record<string, Run> = {
  setup: ticketsSetupCommand,
  'panel create': panelCreateCommand,
  'panel edit': panelEditCommand,
  'panel delete': panelDeleteCommand,
  'panel list': panelListCommand,
  'category add': categoryAddCommand,
  'category edit': categoryEditCommand,
  'category remove': categoryRemoveCommand,
  'category role-add': categoryRoleAddCommand,
  'category role-remove': categoryRoleRemoveCommand,
  'question add': questionAddCommand,
  'question remove': questionRemoveCommand,
  'question list': questionListCommand,
  'config transcripts': ticketTranscriptsCommand,
  'config limit': ticketLimitCommand,
  'config autoclose': ticketAutoCloseCommand,
};

/** Read-only subcommands, open to a quarantined staff member. */
const readOnly: Record<string, true> = { 'panel list': true, 'question list': true };

const modeChoices = [
  { name: 'Private threads in the panel channel', value: 'thread' },
  { name: 'Private channels', value: 'channel' },
] as const;
const styleChoices = [
  { name: 'Buttons', value: 'buttons' },
  { name: 'Menu', value: 'menu' },
] as const;

const panelOption = (option: SlashCommandIntegerOption) =>
  option
    .setName('panel')
    .setDescription('The ticket panel')
    .setRequired(true)
    .setAutocomplete(true);
const categoryOption = (option: SlashCommandIntegerOption) =>
  option
    .setName('category')
    .setDescription('The ticket type')
    .setRequired(true)
    .setAutocomplete(true);
const modeOption = (option: SlashCommandStringOption) =>
  option
    .setName('mode')
    .setDescription('Where its tickets open (default: threads)')
    .addChoices(...modeChoices);
const emojiOption = (option: SlashCommandStringOption) =>
  option.setName('emoji').setDescription('An emoji for its button').setMaxLength(64);
const descriptionOption = (option: SlashCommandStringOption) =>
  option
    .setName('description')
    .setDescription('A line under it in the menu')
    .setMaxLength(ticketLimits.categoryDescriptionMax);
const welcomeOption = (option: SlashCommandStringOption) =>
  option
    .setName('welcome')
    .setDescription('The first message of its tickets')
    .setMaxLength(ticketLimits.welcomeMax);

export class TicketsCommand extends Command {
  public constructor(context: Command.LoaderContext) {
    super(context, { name: 'tickets', description: 'Set up support tickets' });
  }

  public override registerApplicationCommands(registry: Command.Registry) {
    registry.registerChatInputCommand((builder) =>
      builder
        .setName(this.name)
        .setDescription(this.description)
        .setIntegrationTypes(...serverOnly.integrationTypes)
        .setContexts(...serverOnly.contexts)
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
        .addSubcommand((sub) =>
          sub
            .setName('setup')
            .setDescription('Turn tickets on: post a panel members open tickets from')
            .addChannelOption((option) =>
              option
                .setName('channel')
                .setDescription('Where the panel goes')
                .setRequired(true)
                .addChannelTypes(ChannelType.GuildText),
            )
            .addRoleOption((option) =>
              option
                .setName('staff-role')
                .setDescription('The role that handles tickets')
                .setRequired(true),
            )
            .addStringOption(modeOption),
        )
        .addSubcommandGroup((group) =>
          group
            .setName('panel')
            .setDescription('Ticket panels')
            .addSubcommand((sub) =>
              sub
                .setName('create')
                .setDescription('Post a new ticket panel')
                .addChannelOption((option) =>
                  option
                    .setName('channel')
                    .setDescription('Where the panel goes')
                    .setRequired(true)
                    .addChannelTypes(ChannelType.GuildText),
                )
                .addStringOption((option) =>
                  option
                    .setName('title')
                    .setDescription('Its title')
                    .setRequired(true)
                    .setMaxLength(ticketLimits.titleMax),
                )
                .addStringOption((option) =>
                  option
                    .setName('description')
                    .setDescription('Its text')
                    .setMaxLength(ticketLimits.descriptionMax),
                )
                .addStringOption((option) =>
                  option
                    .setName('style')
                    .setDescription('Buttons (default) or a menu')
                    .addChoices(...styleChoices),
                ),
            )
            .addSubcommand((sub) =>
              sub
                .setName('edit')
                .setDescription('Change a panel or move it')
                .addIntegerOption(panelOption)
                .addStringOption((option) =>
                  option
                    .setName('title')
                    .setDescription('New title')
                    .setMaxLength(ticketLimits.titleMax),
                )
                .addStringOption((option) =>
                  option
                    .setName('description')
                    .setDescription('New text')
                    .setMaxLength(ticketLimits.descriptionMax),
                )
                .addStringOption((option) =>
                  option
                    .setName('style')
                    .setDescription('Buttons or a menu')
                    .addChoices(...styleChoices),
                )
                .addChannelOption((option) =>
                  option
                    .setName('channel')
                    .setDescription('Move it to this channel')
                    .addChannelTypes(ChannelType.GuildText),
                )
                .addStringOption((option) =>
                  option
                    .setName('clear')
                    .setDescription('Remove this')
                    .addChoices({ name: 'Description', value: 'description' }),
                ),
            )
            .addSubcommand((sub) =>
              sub
                .setName('delete')
                .setDescription('Delete a panel and its ticket types')
                .addIntegerOption(panelOption),
            )
            .addSubcommand((sub) =>
              sub.setName('list').setDescription('Show every panel and ticket type'),
            ),
        )
        .addSubcommandGroup((group) =>
          group
            .setName('category')
            .setDescription('Ticket types: the buttons or menu entries of a panel')
            .addSubcommand((sub) =>
              sub
                .setName('add')
                .setDescription('Add a ticket type to a panel')
                .addIntegerOption(panelOption)
                .addStringOption((option) =>
                  option
                    .setName('label')
                    .setDescription('Its button or menu label')
                    .setRequired(true)
                    .setMaxLength(ticketLimits.labelMax),
                )
                .addRoleOption((option) =>
                  option
                    .setName('staff-role')
                    .setDescription('The role that handles these tickets')
                    .setRequired(true),
                )
                .addStringOption(emojiOption)
                .addStringOption(descriptionOption)
                .addStringOption(modeOption)
                .addChannelOption((option) =>
                  option
                    .setName('parent')
                    .setDescription('The category its channels open in')
                    .addChannelTypes(ChannelType.GuildCategory),
                )
                .addStringOption(welcomeOption)
                .addBooleanOption((option) =>
                  option.setName('ping').setDescription('Ping its staff roles (default: yes)'),
                ),
            )
            .addSubcommand((sub) =>
              sub
                .setName('edit')
                .setDescription('Change a ticket type')
                .addIntegerOption(categoryOption)
                .addStringOption((option) =>
                  option
                    .setName('label')
                    .setDescription('New label')
                    .setMaxLength(ticketLimits.labelMax),
                )
                .addStringOption(emojiOption)
                .addStringOption(descriptionOption)
                .addStringOption(modeOption)
                .addChannelOption((option) =>
                  option
                    .setName('parent')
                    .setDescription('The category its channels open in')
                    .addChannelTypes(ChannelType.GuildCategory),
                )
                .addStringOption(welcomeOption)
                .addBooleanOption((option) =>
                  option.setName('ping').setDescription('Ping its staff roles'),
                )
                .addStringOption((option) =>
                  option
                    .setName('clear')
                    .setDescription('Remove this')
                    .addChoices(
                      { name: 'Emoji', value: 'emoji' },
                      { name: 'Description', value: 'description' },
                      { name: 'Welcome', value: 'welcome' },
                      { name: 'Parent', value: 'parent' },
                    ),
                ),
            )
            .addSubcommand((sub) =>
              sub
                .setName('remove')
                .setDescription('Remove a ticket type')
                .addIntegerOption(categoryOption),
            )
            .addSubcommand((sub) =>
              sub
                .setName('role-add')
                .setDescription('Add a staff role to a ticket type')
                .addIntegerOption(categoryOption)
                .addRoleOption((option) =>
                  option.setName('role').setDescription('The role').setRequired(true),
                ),
            )
            .addSubcommand((sub) =>
              sub
                .setName('role-remove')
                .setDescription('Remove a staff role from a ticket type')
                .addIntegerOption(categoryOption)
                .addRoleOption((option) =>
                  option.setName('role').setDescription('The role').setRequired(true),
                ),
            ),
        )
        .addSubcommandGroup((group) =>
          group
            .setName('question')
            .setDescription('Questions asked before a ticket opens')
            .addSubcommand((sub) =>
              sub
                .setName('add')
                .setDescription('Ask a question before this type of ticket opens')
                .addIntegerOption(categoryOption)
                .addStringOption((option) =>
                  option
                    .setName('label')
                    .setDescription('The question')
                    .setRequired(true)
                    .setMaxLength(ticketLimits.questionMax),
                )
                .addStringOption((option) =>
                  option
                    .setName('style')
                    .setDescription('A long answer (default) or a short one')
                    .addChoices(
                      { name: 'Long', value: 'paragraph' },
                      { name: 'Short', value: 'short' },
                    ),
                )
                .addBooleanOption((option) =>
                  option.setName('required').setDescription('Must be answered (default: yes)'),
                )
                .addStringOption((option) =>
                  option
                    .setName('placeholder')
                    .setDescription('A hint shown in the empty field')
                    .setMaxLength(ticketLimits.placeholderMax),
                ),
            )
            .addSubcommand((sub) =>
              sub
                .setName('remove')
                .setDescription('Stop asking a question')
                .addIntegerOption(categoryOption)
                .addIntegerOption((option) =>
                  option
                    .setName('number')
                    .setDescription('Its number in the list')
                    .setRequired(true)
                    .setMinValue(1)
                    .setMaxValue(ticketLimits.maxQuestions),
                ),
            )
            .addSubcommand((sub) =>
              sub
                .setName('list')
                .setDescription('Show the questions of a ticket type')
                .addIntegerOption(categoryOption),
            ),
        )
        .addSubcommandGroup((group) =>
          group
            .setName('config')
            .setDescription('Transcripts, limits and auto-close')
            .addSubcommand((sub) =>
              sub
                .setName('transcripts')
                .setDescription('Keep transcripts of closed tickets (no channel: stop)')
                .addChannelOption((option) =>
                  option
                    .setName('channel')
                    .setDescription('A staff-only channel')
                    .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement),
                ),
            )
            .addSubcommand((sub) =>
              sub
                .setName('limit')
                .setDescription('How many tickets a member may have open at once')
                .addIntegerOption((option) =>
                  option
                    .setName('count')
                    .setDescription('From 1 to 10')
                    .setRequired(true)
                    .setMinValue(1)
                    .setMaxValue(ticketLimits.maxOpenPerMember),
                ),
            )
            .addSubcommand((sub) =>
              sub
                .setName('autoclose')
                .setDescription('Close tickets after hours without a message (0: never)')
                .addIntegerOption((option) =>
                  option
                    .setName('hours')
                    .setDescription('Hours, 0 to turn it off')
                    .setRequired(true)
                    .setMinValue(0)
                    .setMaxValue(ticketLimits.maxAutoCloseHours),
                ),
            ),
        ),
    );
  }

  /** Suggests the server's panels and ticket types, to Manage Server members only. */
  public override async autocompleteRun(interaction: AutocompleteInteraction) {
    const guild = interaction.guild;
    const focused = interaction.options.getFocused(true);
    const query = String(focused.value);
    const allowed = guild && interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild);
    const choices = !allowed
      ? []
      : focused.name === 'panel'
        ? ticketPanelChoices(this.container.db, guild, query)
        : focused.name === 'category'
          ? ticketCategoryChoices(this.container.db, guild, query)
          : [];
    // The interaction expires after 3 seconds and a late answer throws; nothing to tell anyone.
    await interaction.respond(choices).catch(() => undefined);
  }

  public override async chatInputRun(interaction: ChatInputCommandInteraction) {
    if (!interaction.guild?.available) {
      return interaction.reply(errorReply('Use this in a server where I am.'));
    }
    // The default member permission can be widened in Server Settings -> Integrations.
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
      return interaction.reply(errorReply(ticketsNeedManageServer));
    }
    const group = interaction.options.getSubcommandGroup(false);
    const name = group
      ? `${group} ${interaction.options.getSubcommand()}`
      : interaction.options.getSubcommand();
    const run = runs[name];
    if (!run) return interaction.reply(errorReply('Unknown subcommand.'));
    const quarantined = readOnly[name]
      ? undefined
      : quarantineRefusal(this.container.db, interaction.guild.id, interaction.user.id);
    if (quarantined) return interaction.reply(errorReply(quarantined));
    return run(interaction, { db: this.container.db });
  }
}
