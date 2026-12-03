import { Command } from '@sapphire/framework';
import { type ChatInputCommandInteraction, PermissionFlagsBits } from 'discord.js';
import { serverOnly } from '../../features/install/index.js';
import { roleCommand, roleTargets } from '../../features/roles/index.js';

const targetLabels = { humans: 'members', bots: 'bots', both: 'members and bots' } as const;

export class RoleCommand extends Command {
  public constructor(context: Command.LoaderContext) {
    super(context, { name: 'role', description: 'Add or remove roles (Manage Roles)' });
  }

  public override registerApplicationCommands(registry: Command.Registry) {
    const roleOption = (o: import('discord.js').SlashCommandRoleOption) =>
      o.setName('role').setDescription('The role').setRequired(true);
    const userOption = (o: import('discord.js').SlashCommandUserOption) =>
      o.setName('user').setDescription('The member').setRequired(true);
    const targetOption = (o: import('discord.js').SlashCommandStringOption) =>
      o
        .setName('target')
        .setDescription('Who it applies to (default: members)')
        .addChoices(...roleTargets.map((value) => ({ name: targetLabels[value], value })));

    registry.registerChatInputCommand((builder) =>
      builder
        .setName(this.name)
        .setDescription(this.description)
        .setIntegrationTypes(...serverOnly.integrationTypes)
        .setContexts(...serverOnly.contexts)
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageRoles)
        .addSubcommand((sub) =>
          sub
            .setName('add')
            .setDescription('Give a role to one member')
            .addRoleOption(roleOption)
            .addUserOption(userOption),
        )
        .addSubcommand((sub) =>
          sub
            .setName('remove')
            .setDescription('Take a role from one member')
            .addRoleOption(roleOption)
            .addUserOption(userOption),
        )
        .addSubcommand((sub) =>
          sub
            .setName('add-all')
            .setDescription('Give a role to everyone')
            .addRoleOption(roleOption)
            .addStringOption(targetOption),
        )
        .addSubcommand((sub) =>
          sub
            .setName('remove-all')
            .setDescription('Take a role from everyone')
            .addRoleOption(roleOption)
            .addStringOption(targetOption),
        ),
    );
  }

  public override async chatInputRun(interaction: ChatInputCommandInteraction) {
    return roleCommand(interaction, { db: this.container.db });
  }
}
