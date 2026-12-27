import { Command } from '@sapphire/framework';
import {
  type ChatInputCommandInteraction,
  PermissionFlagsBits,
  type SlashCommandSubcommandBuilder,
} from 'discord.js';
import { quarantineRefusal } from '../../features/antinuke/store.js';
import {
  type AdminAction,
  adminAdjust,
  adminCard,
  admin as adminConfig,
  botsHaveNoWallets,
  ecoNeedsManageServer,
  ecoNeedsReason,
  ecoNotAMember,
  InsufficientFundsError,
} from '../../features/economy/index.js';
import { serverOnly } from '../../features/install/index.js';
import { logEconomy } from '../../features/logs/send.js';
import { cardReply, coins, errorReply } from '../../features/ui/index.js';

export class EcoCommand extends Command {
  public constructor(context: Command.LoaderContext) {
    super(context, { name: 'eco', description: 'Give or take coins (Manage Server)' });
  }

  public override registerApplicationCommands(registry: Command.Registry) {
    const withOptions = (sub: SlashCommandSubcommandBuilder, verb: string) =>
      sub
        .setDescription(`${verb} coins`)
        .addUserOption((o) => o.setName('user').setDescription('The member').setRequired(true))
        .addIntegerOption((o) =>
          o
            .setName('amount')
            .setDescription('How many coins')
            .setRequired(true)
            .setMinValue(1)
            .setMaxValue(adminConfig.maxAmount),
        )
        .addStringOption((o) =>
          o
            .setName('reason')
            .setDescription('Why')
            .setRequired(true)
            .setMaxLength(adminConfig.reasonMaxLength),
        );

    registry.registerChatInputCommand((builder) =>
      builder
        .setName(this.name)
        .setDescription(this.description)
        .setIntegrationTypes(...serverOnly.integrationTypes)
        .setContexts(...serverOnly.contexts)
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
        .addSubcommand((sub) => withOptions(sub.setName('give'), 'Give'))
        .addSubcommand((sub) => withOptions(sub.setName('take'), 'Take')),
    );
  }

  public override async chatInputRun(interaction: ChatInputCommandInteraction) {
    // The default member permission can be widened in Server Settings -> Integrations; coins only
    // move for members who really have Manage Server.
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
      return interaction.reply(errorReply(ecoNeedsManageServer));
    }
    const quarantined = quarantineRefusal(
      this.container.db,
      interaction.guildId as string,
      interaction.user.id,
    );
    if (quarantined) return interaction.reply(errorReply(quarantined));
    const action = interaction.options.getSubcommand() as AdminAction;
    const user = interaction.options.getUser('user', true);
    const amount = interaction.options.getInteger('amount', true);
    const reason = interaction.options.getString('reason', true);
    if (user.bot) {
      return interaction.reply(errorReply(botsHaveNoWallets));
    }
    if (interaction.options.getMember('user') === null) {
      return interaction.reply(errorReply(ecoNotAMember(user.id)));
    }
    // Discord accepts a reason of only spaces; adminAdjust would reject it with a RangeError.
    if (reason.trim() === '') {
      return interaction.reply(errorReply(ecoNeedsReason));
    }

    try {
      const result = adminAdjust(this.container.db, {
        guildId: interaction.guildId as string,
        userId: user.id,
        actorId: interaction.user.id,
        action,
        amount,
        reason,
        now: Date.now(),
      });
      // Before the reply: the coins have moved, so they are logged even when the reply fails.
      void logEconomy(interaction.guildId as string, {
        type: 'admin_adjust',
        actorId: interaction.user.id,
        userId: user.id,
        action,
        amount,
        reason: reason.trim(),
        balance: result.balance,
      });
      return await interaction.reply(
        cardReply(adminCard(action, user.id, result, reason.trim()), { ephemeral: true }),
      );
    } catch (error) {
      if (error instanceof InsufficientFundsError) {
        return interaction.reply(
          errorReply(`<@${user.id}> only has ${coins(error.balance)} coins.`),
        );
      }
      throw error;
    }
  }
}
