import { Command } from '@sapphire/framework';
import type { ChatInputCommandInteraction } from 'discord.js';
import { everywhere } from '../../features/install/index.js';
import { privacyExport, sendExport } from '../../features/privacy/index.js';

export class PrivacyCommand extends Command {
  public constructor(context: Command.LoaderContext) {
    super(context, {
      name: 'privacy',
      description: 'Get a file with what the bot stores about you',
      cooldownDelay: privacyExport.cooldownMs,
    });
  }

  public override registerApplicationCommands(registry: Command.Registry) {
    registry.registerChatInputCommand((builder) =>
      builder
        .setName(this.name)
        .setDescription(this.description)
        .setIntegrationTypes(...everywhere.integrationTypes)
        .setContexts(...everywhere.contexts)
        .addSubcommand((sub) =>
          sub
            .setName('export')
            .setDescription(
              'Get a private file with what the bot stores about you, in every server',
            ),
        ),
    );
  }

  public override async chatInputRun(interaction: ChatInputCommandInteraction) {
    await sendExport(this, this.container.db, interaction);
  }
}
