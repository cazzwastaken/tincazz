import { Command } from '@sapphire/framework';
import type { ChatInputCommandInteraction, Message } from 'discord.js';
import { everywhere } from '../../features/install/index.js';
import { accents, card, cardReply } from '../../features/ui/index.js';

export class PingCommand extends Command {
  public constructor(context: Command.LoaderContext) {
    super(context, {
      name: 'ping',
      description: 'Shows the bot latency',
    });
  }

  public override registerApplicationCommands(registry: Command.Registry) {
    registry.registerChatInputCommand((builder) =>
      builder
        .setName(this.name)
        .setDescription(this.description)
        .setIntegrationTypes(...everywhere.integrationTypes)
        .setContexts(...everywhere.contexts),
    );
  }

  public override async chatInputRun(interaction: ChatInputCommandInteraction) {
    const { resource } = await interaction.reply({
      ...cardReply(card(accents.brand, 'Pinging...')),
      withResponse: true,
    });
    const roundTrip = (resource?.message?.createdTimestamp ?? 0) - interaction.createdTimestamp;
    await interaction.editReply(cardReply(card(accents.brand, this.formatPong(roundTrip))));
  }

  public override async messageRun(message: Message) {
    const reply = await message.reply(cardReply(card(accents.brand, 'Pinging...')));
    const roundTrip = reply.createdTimestamp - message.createdTimestamp;
    await reply.edit(cardReply(card(accents.brand, this.formatPong(roundTrip))));
  }

  private formatPong(roundTrip: number) {
    const heartbeat = Math.round(this.container.client.ws.ping);
    return `Pong! Round trip: ${roundTrip}ms, gateway heartbeat: ${heartbeat}ms`;
  }
}
