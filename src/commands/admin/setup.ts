import { Command } from '@sapphire/framework';
import { type ChatInputCommandInteraction, PermissionFlagsBits } from 'discord.js';
import { quarantineRefusal } from '../../features/antinuke/store.js';
import { serverOnly } from '../../features/install/index.js';
import { setupCard, setupNeedsManageServer, setupNeedsServer } from '../../features/setup/index.js';
import { cardReply, errorReply } from '../../features/ui/index.js';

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
    const guild = interaction.guild;
    if (!guild?.available) return interaction.reply(errorReply(setupNeedsServer));
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
      return interaction.reply(errorReply(setupNeedsManageServer));
    }
    const quarantined = quarantineRefusal(this.container.db, guild.id, interaction.user.id);
    if (quarantined) return interaction.reply(errorReply(quarantined));
    const origin = { actorId: interaction.user.id, originId: interaction.id };
    return interaction.reply(
      cardReply(setupCard(this.container.db, guild, origin, { page: 'logs' }), { ephemeral: true }),
    );
  }
}
