import { Command } from '@sapphire/framework';
import type { ChatInputCommandInteraction, Message } from 'discord.js';
import { runClaim } from '../../features/economy/index.js';
import { serverOnly } from '../../features/install/index.js';
import { cardReply, errorReply, messageErrorReply } from '../../features/ui/index.js';

export class CollectCommand extends Command {
  public constructor(context: Command.LoaderContext) {
    super(context, {
      name: 'collect',
      description: 'Collect the coins stacked up since your last collect',
    });
  }

  public override registerApplicationCommands(registry: Command.Registry) {
    registry.registerChatInputCommand((builder) =>
      builder
        .setName(this.name)
        .setDescription(this.description)
        .setIntegrationTypes(...serverOnly.integrationTypes)
        .setContexts(...serverOnly.contexts),
    );
  }

  public override async messageRun(message: Message) {
    // Wallets are per guild, so there is nothing to claim in a DM.
    if (!message.guildId) return;
    const claim = this.claim(message.guildId, message.author.id);
    return message.reply('error' in claim ? messageErrorReply(claim.error) : cardReply(claim.card));
  }

  public override async chatInputRun(interaction: ChatInputCommandInteraction) {
    const claim = this.claim(interaction.guildId as string, interaction.user.id);
    return interaction.reply('error' in claim ? errorReply(claim.error) : cardReply(claim.card));
  }

  private claim(guildId: string, userId: string) {
    return runClaim('collect', this.container.db, guildId, userId, Date.now());
  }
}
