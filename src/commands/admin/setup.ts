import { Command } from '@sapphire/framework';
import { type ChatInputCommandInteraction, PermissionFlagsBits } from 'discord.js';
import { serverOnly } from '../../features/install/index.js';
import { openSetup } from '../../features/setup/index.js';

export class SetupCommand extends Command {
  public constructor(context: Command.LoaderContext) {
    super(context, { name: 'setup', description: 'Guided setup for this server' });
  }

  public override registerApplicationCommands(registry: Command.Registry) {
    registry.registerChatInputCommand((builder) =>
      builder
        .setName(this.name)
        .setDescription(this.description)
        .setIntegrationTypes(...serverOnly.integrationTypes)
        .setContexts(...serverOnly.contexts)
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),
    );
  }

  public override chatInputRun(interaction: ChatInputCommandInteraction) {
    return openSetup(interaction, this.container.db, { page: 'quick' });
  }
}
