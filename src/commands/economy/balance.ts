import { type Args, Command } from '@sapphire/framework';
import {
  ApplicationCommandType,
  type ChatInputCommandInteraction,
  type Message,
  type User,
} from 'discord.js';
import {
  balanceCard,
  botsHaveNoWallets,
  findWallet,
  getOrCreateWallet,
  playerArg,
} from '../../features/economy/index.js';
import { serverOnly } from '../../features/install/index.js';
import { equippedLook } from '../../features/shop/index.js';
import { leaderboardRank } from '../../features/stats/index.js';
import { cardReply, errorReply, messageErrorReply } from '../../features/ui/index.js';

/** The name of the user context menu command (right-click a user > Apps). */
const balanceMenu = 'Balance';

export class BalanceCommand extends Command {
  public constructor(context: Command.LoaderContext) {
    super(context, {
      name: 'balance',
      description: 'Shows how many coins you have',
      aliases: ['bal'],
    });
  }

  public override registerApplicationCommands(registry: Command.Registry) {
    registry.registerChatInputCommand((builder) =>
      builder
        .setName(this.name)
        .setDescription(this.description)
        .setIntegrationTypes(...serverOnly.integrationTypes)
        .setContexts(...serverOnly.contexts)
        .addUserOption((option) =>
          option.setName('user').setDescription('Whose balance to show (default: you)'),
        ),
    );
    registry.registerContextMenuCommand((builder) =>
      builder
        .setName(balanceMenu)
        .setType(ApplicationCommandType.User)
        .setIntegrationTypes(...serverOnly.integrationTypes)
        .setContexts(...serverOnly.contexts),
    );
  }

  public override async messageRun(message: Message, args: Args) {
    // Wallets are per guild, so there is nothing to show in a DM.
    if (!message.guildId) return;
    const player = await playerArg(message, args);
    if ('error' in player) return message.reply(messageErrorReply(player.error));
    return message.reply(this.view(message.guildId, message.author, player.user));
  }

  public override async chatInputRun(interaction: ChatInputCommandInteraction) {
    const target = interaction.options.getUser('user') ?? interaction.user;
    return interaction.reply(this.view(interaction.guildId as string, interaction.user, target));
  }

  public override async contextMenuRun(interaction: Command.ContextMenuCommandInteraction) {
    if (!interaction.isUserContextMenuCommand()) return;
    const { guildId, user, targetUser } = interaction;
    return interaction.reply(this.view(guildId as string, user, targetUser));
  }

  /** The balance reply, shared by `/balance`, `?balance` and the menu. Only the caller's wallet is created. */
  private view(guildId: string, caller: User, target: User) {
    const { db } = this.container;
    if (target.bot) {
      return errorReply(botsHaveNoWallets);
    }
    const wallet =
      target.id === caller.id
        ? getOrCreateWallet(db, guildId, target.id, Date.now())
        : findWallet(db, guildId, target.id);
    // A departed member's wallet reads as never played; an empty one is shown, unranked.
    const summary =
      wallet && wallet.departedAt === null
        ? {
            balance: wallet.balance,
            rank: leaderboardRank(db, guildId, 'coins', target.id)?.rank,
          }
        : undefined;
    return cardReply(balanceCard(target.id, summary, equippedLook(db, guildId, target.id)));
  }
}
