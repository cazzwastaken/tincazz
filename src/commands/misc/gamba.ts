import { type Args, Command, CommandOptionsRunTypeEnum } from '@sapphire/framework';
import type { ChatInputCommandInteraction, Message } from 'discord.js';
import { runAnimatedGame } from '../../features/animation/index.js';
import {
  assignJackpotRole,
  formatGambaFollowUp,
  formatGambaReply,
  type JackpotMember,
  settleSpin,
  showSpin,
  spin,
  spinErrorText,
} from '../../features/gamba/index.js';
import { serverOnly } from '../../features/install/index.js';
import { spinLogEvent } from '../../features/logs/economy.js';
import { logEconomy } from '../../features/logs/send.js';
import { gameChannelDenied } from '../../features/settings/index.js';
import { errorReply, messageErrorReply } from '../../features/ui/index.js';

export class GambaCommand extends Command {
  public constructor(context: Command.LoaderContext) {
    super(context, {
      name: 'gamba',
      description: 'Spin the gamba slot machine',
      runIn: CommandOptionsRunTypeEnum.GuildAny,
    });
  }

  public override registerApplicationCommands(registry: Command.Registry) {
    registry.registerChatInputCommand((builder) =>
      builder
        .setName(this.name)
        .setDescription(this.description)
        .setIntegrationTypes(...serverOnly.integrationTypes)
        .setContexts(...serverOnly.contexts)
        .addStringOption((option) =>
          option
            .setName('bet')
            .setDescription('Coins to bet: 1 to 10,000, all, half or 2.5k (default: 1)'),
        ),
    );
  }

  public override async messageRun(message: Message, args: Args) {
    const denied = gameChannelDenied(
      this.container.db,
      message.guildId as string,
      message.channelId,
      message.channel,
    );
    if (denied) return message.reply(messageErrorReply(denied));
    const bet = (await args.restResult('string')).unwrapOr(undefined);
    const userId = message.author.id;
    return runAnimatedGame({
      settle: () =>
        settleSpin(
          this.container.db,
          { guildId: message.guildId as string, userId, bet },
          Date.now(),
          { assignJackpotRole: (roleId) => assignJackpotRole(message.member, userId, roleId) },
        ),
      errorText: spinErrorText,
      reject: (text) => message.reply(messageErrorReply(text)),
      show: async ({ played, roleAssigned, jackpotRoleId }) => {
        const sent = await message.reply({
          content: formatGambaReply(played),
          allowedMentions: { repliedUser: true },
          // The player may delete the command before the result is ready: post it anyway.
          failIfNotExists: false,
        });
        const event = spinLogEvent(userId, played, roleAssigned);
        if (event) void logEconomy(message.guildId as string, event);
        const followUp = formatGambaFollowUp(
          message.author.toString(),
          played,
          roleAssigned,
          jackpotRoleId,
        );
        await this.announce(userId, followUp !== undefined, () =>
          sent.reply({ content: followUp, allowedMentions: { users: [userId] } }),
        );
      },
    });
  }

  public override async chatInputRun(interaction: ChatInputCommandInteraction) {
    const denied = gameChannelDenied(
      this.container.db,
      interaction.guildId as string,
      interaction.channelId,
      interaction.channel,
    );
    if (denied) return interaction.reply(errorReply(denied));
    const bet = interaction.options.getString('bet') ?? undefined;
    const userId = interaction.user.id;
    const member: JackpotMember | null = interaction.inCachedGuild() ? interaction.member : null;
    return runAnimatedGame({
      settle: () =>
        spin(
          this.container.db,
          { guildId: interaction.guildId as string, userId, bet },
          Date.now(),
          { assignJackpotRole: (roleId) => assignJackpotRole(member, userId, roleId) },
        ),
      errorText: spinErrorText,
      reject: (text) => interaction.reply(errorReply(text)),
      show: (messages) => showSpin(interaction, messages),
    });
  }

  /** Sends the announcement on its own: a failure is logged and never undoes the sent card. */
  private async announce(userId: string, hasAnnouncement: boolean, send: () => Promise<unknown>) {
    if (!hasAnnouncement) {
      return;
    }
    try {
      await send();
    } catch (error) {
      this.container.logger.error(
        `gamba: could not send the announcement for ${userId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
}
