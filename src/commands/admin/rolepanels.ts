import { Command } from '@sapphire/framework';
import {
  type AutocompleteInteraction,
  ChannelType,
  type ChatInputCommandInteraction,
  PermissionFlagsBits,
  type SlashCommandIntegerOption,
  type SlashCommandStringOption,
} from 'discord.js';
import { serverOnly } from '../../features/install/index.js';
import {
  type RolePanelCommandDeps,
  rolePanelChoices,
  rolePanelCreateCommand,
  rolePanelDeleteCommand,
  rolePanelEditCommand,
  rolePanelLimits,
  rolePanelListCommand,
  rolePanelRoleAddCommand,
  rolePanelRoleChoices,
  rolePanelRoleEditCommand,
  rolePanelRoleRemoveCommand,
  rolePanelsNeedPermissions,
} from '../../features/role-panels/index.js';
import { errorReply } from '../../features/ui/index.js';

type Run = (
  interaction: ChatInputCommandInteraction,
  deps: RolePanelCommandDeps,
) => Promise<unknown>;

/** Each subcommand by `group sub`. All but the read-only list refuse a quarantined caller. */
const runs: Record<string, Run> = {
  'panel create': rolePanelCreateCommand,
  'panel edit': rolePanelEditCommand,
  'panel delete': rolePanelDeleteCommand,
  'panel list': rolePanelListCommand,
  'role add': rolePanelRoleAddCommand,
  'role edit': rolePanelRoleEditCommand,
  'role remove': rolePanelRoleRemoveCommand,
};

const needed = PermissionFlagsBits.ManageGuild | PermissionFlagsBits.ManageRoles;

const panelOption = (option: SlashCommandIntegerOption) =>
  option.setName('panel').setDescription('The role panel').setRequired(true).setAutocomplete(true);
const roleOption = (option: SlashCommandStringOption) =>
  option
    .setName('role')
    .setDescription('A role on a panel')
    .setRequired(true)
    .setAutocomplete(true);
const labelOption = (option: SlashCommandStringOption) =>
  option
    .setName('label')
    .setDescription('Its button or menu text')
    .setMaxLength(rolePanelLimits.labelMax);
const emojiOption = (option: SlashCommandStringOption) =>
  option.setName('emoji').setDescription('An emoji for its button').setMaxLength(64);
const styleOption = (option: SlashCommandStringOption) =>
  option
    .setName('style')
    .setDescription('Buttons or a menu (a new panel has buttons)')
    .addChoices({ name: 'Buttons', value: 'buttons' }, { name: 'Menu', value: 'menu' });
const modeOption = (option: SlashCommandStringOption) =>
  option
    .setName('mode')
    .setDescription('How many of its roles a member can have (a new panel allows any number)')
    .addChoices({ name: 'Any number', value: 'any' }, { name: 'Only one', value: 'one' });

export class RolePanelsCommand extends Command {
  public constructor(context: Command.LoaderContext) {
    super(context, { name: 'rolepanels', description: 'Panels members pick their own roles from' });
  }

  public override registerApplicationCommands(registry: Command.Registry) {
    registry.registerChatInputCommand((builder) =>
      builder
        .setName(this.name)
        .setDescription(this.description)
        .setIntegrationTypes(...serverOnly.integrationTypes)
        .setContexts(...serverOnly.contexts)
        .setDefaultMemberPermissions(needed)
        .addSubcommandGroup((group) =>
          group
            .setName('panel')
            .setDescription('Role panels')
            .addSubcommand((sub) =>
              sub
                .setName('create')
                .setDescription('Post a new role panel')
                .addChannelOption((option) =>
                  option
                    .setName('channel')
                    .setDescription('Where the panel goes')
                    .setRequired(true)
                    .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement),
                )
                .addStringOption((option) =>
                  option
                    .setName('title')
                    .setDescription('Its title')
                    .setRequired(true)
                    .setMaxLength(rolePanelLimits.titleMax),
                )
                .addStringOption((option) =>
                  option
                    .setName('description')
                    .setDescription('Its text')
                    .setMaxLength(rolePanelLimits.descriptionMax),
                )
                .addStringOption(modeOption)
                .addStringOption(styleOption),
            )
            .addSubcommand((sub) =>
              sub
                .setName('edit')
                .setDescription('Change a panel, move it or post it again')
                .addIntegerOption(panelOption)
                .addStringOption((option) =>
                  option
                    .setName('title')
                    .setDescription('New title')
                    .setMaxLength(rolePanelLimits.titleMax),
                )
                .addStringOption((option) =>
                  option
                    .setName('description')
                    .setDescription('New text')
                    .setMaxLength(rolePanelLimits.descriptionMax),
                )
                .addStringOption(modeOption)
                .addStringOption(styleOption)
                .addChannelOption((option) =>
                  option
                    .setName('channel')
                    .setDescription('Move it to this channel')
                    .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement),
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
                .setDescription('Delete a panel (members keep their roles)')
                .addIntegerOption(panelOption),
            )
            .addSubcommand((sub) =>
              sub
                .setName('list')
                .setDescription('Show every panel, or one in full')
                .addIntegerOption((option) => panelOption(option).setRequired(false)),
            ),
        )
        .addSubcommandGroup((group) =>
          group
            .setName('role')
            .setDescription('The roles a panel offers')
            .addSubcommand((sub) =>
              sub
                .setName('add')
                .setDescription('Let members pick a role on a panel')
                .addIntegerOption(panelOption)
                .addRoleOption((option) =>
                  option
                    .setName('role')
                    .setDescription('A role without moderator permissions')
                    .setRequired(true),
                )
                .addStringOption(labelOption)
                .addStringOption(emojiOption),
            )
            .addSubcommand((sub) =>
              sub
                .setName('edit')
                .setDescription("Change a role's label or emoji")
                .addStringOption(roleOption)
                .addStringOption(labelOption)
                .addStringOption(emojiOption)
                .addStringOption((option) =>
                  option
                    .setName('clear')
                    .setDescription('Remove this')
                    .addChoices({ name: 'Emoji', value: 'emoji' }),
                ),
            )
            .addSubcommand((sub) =>
              sub
                .setName('remove')
                .setDescription('Take a role off its panel (members keep it)')
                .addStringOption(roleOption),
            ),
        ),
    );
  }

  public override async autocompleteRun(interaction: AutocompleteInteraction) {
    const guild = interaction.guild;
    const focused = interaction.options.getFocused(true);
    const query = String(focused.value);
    const allowed = guild && interaction.memberPermissions?.has(needed);
    const choices = !allowed
      ? []
      : focused.name === 'panel'
        ? rolePanelChoices(this.container.db, guild, query)
        : focused.name === 'role'
          ? rolePanelRoleChoices(this.container.db, guild, query)
          : [];
    // The interaction expires after 3 seconds and a late answer throws; nothing to tell anyone.
    await interaction.respond(choices).catch(() => undefined);
  }

  public override async chatInputRun(interaction: ChatInputCommandInteraction) {
    if (!interaction.guild?.available) {
      return interaction.reply(errorReply('Use this in a server where I am.'));
    }
    // The default member permission can be widened in Server Settings -> Integrations.
    if (!interaction.memberPermissions?.has(needed)) {
      return interaction.reply(errorReply(rolePanelsNeedPermissions));
    }
    const name = `${interaction.options.getSubcommandGroup(false)} ${interaction.options.getSubcommand()}`;
    const run = runs[name];
    if (!run) return interaction.reply(errorReply('Unknown subcommand.'));
    return run(interaction, { db: this.container.db });
  }
}
