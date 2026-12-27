import { type Args, Command } from '@sapphire/framework';
import {
  ApplicationCommandType,
  type ChatInputCommandInteraction,
  type Message,
  type User,
} from 'discord.js';
import { botsHaveNoWallets, getOrCreateWallet, playerArg } from '../../features/economy/index.js';
import { serverOnly } from '../../features/install/index.js';
import { equippedLook } from '../../features/shop/index.js';
import { playerProfile, profileCard, recentPlays } from '../../features/stats/index.js';
import { cardReply, errorReply, messageErrorReply } from '../../features/ui/index.js';

/** The name of the user context menu command (right-click a user > Apps). */
const statsMenu = 'Stats';

export class StatsCommand extends Command {
  public constructor(context: Command.LoaderContext) {
    super(context, {
      name: 'stats',
      description: 'Shows a gamba profile',
      aliases: ['rank', 'profile'],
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
          option.setName('user').setDescription('Whose stats to show (default: you)'),
        ),
    );
    registry.registerContextMenuCommand((builder) =>
      builder
        .setName(statsMenu)
        .setType(ApplicationCommandType.User)
        .setIntegrationTypes(...serverOnly.integrationTypes)
        .setContexts(...serverOnly.contexts),
    );
  }

  public override async messageRun(message: Message, args: Args) {
    // Stats are per guild, so there is nothing to show in a DM.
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

  /** The profile reply, shared by `/stats`, `?stats` and the menu. Only the caller's wallet is created. */
  private view(guildId: string, caller: User, target: User) {
    const { db } = this.container;
    if (target.bot) {
      return errorReply(botsHaveNoWallets);
    }

    const now = Date.now();
    if (target.id === caller.id) {
      getOrCreateWallet(db, guildId, target.id, now);
    }
    const profile = playerProfile(db, guildId, target.id, now);
    const recent = profile ? recentPlays(db, guildId, target.id) : [];
    const look = equippedLook(db, guildId, target.id);
    return cardReply(profileCard(target.id, target.displayAvatarURL(), profile, recent, look));
  }
}
