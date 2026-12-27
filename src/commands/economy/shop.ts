import { Command } from '@sapphire/framework';
import type { ChatInputCommandInteraction, Message } from 'discord.js';
import { serverOnly } from '../../features/install/index.js';
import { shopCard, visitorOf } from '../../features/shop/index.js';
import { cardReply } from '../../features/ui/index.js';

export class ShopCommand extends Command {
  public constructor(context: Command.LoaderContext) {
    super(context, { name: 'shop', description: 'Spend your coins' });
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
    // Wallets are per guild, so there is nothing to sell in a DM.
    if (!message.guildId) return;
    return message.reply(cardReply(this.open(message, message.author.id)));
  }

  public override async chatInputRun(interaction: ChatInputCommandInteraction) {
    const card = this.open(interaction, interaction.user.id);
    return interaction.reply(cardReply(card, { ephemeral: true }));
  }

  private open({ guild, guildId, member }: Message | ChatInputCommandInteraction, userId: string) {
    const visitor = visitorOf({ guild, guildId, member, userId });
    return shopCard(this.container.db, visitor, 'home', Date.now());
  }
}
