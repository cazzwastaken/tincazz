import { type Args, Command, CommandOptionsRunTypeEnum } from '@sapphire/framework';
import {
  ApplicationCommandType,
  type ChatInputCommandInteraction,
  type ContainerBuilder,
  type Message,
  type SlashCommandSubcommandBuilder,
  type UserContextMenuCommandInteraction,
} from 'discord.js';
import { type FlipSide, flipSides } from '../../db/schema.js';
import {
  type GameSurface,
  interactionSurface,
  messageSurface,
  play,
  runAnimatedGame,
} from '../../features/animation/index.js';
import {
  botFlipCard,
  botFlipFrames,
  type ChallengeView,
  cannotChallengeBot,
  cannotChallengeSelf,
  challengeCard,
  coinflip,
  flipErrorText,
  flipUsage,
  memberNotFound,
  parseFlipArgs,
  reserveChallengeSlot,
  settleBotFlip,
  trackChallengeCard,
  wager,
} from '../../features/coinflip/index.js';
import { getOrCreateWallet } from '../../features/economy/index.js';
import { parseBet } from '../../features/gamba/index.js';
import { serverOnly } from '../../features/install/index.js';
import { gameChannelDenied } from '../../features/settings/index.js';
import { serverPrefix } from '../../features/settings/prefix.js';
import { cardReply, errorReply, messageErrorReply } from '../../features/ui/index.js';

/** The name of the user context menu command (right-click a user > Apps). */
const challengeMenu = 'Coinflip challenge';

/** A game surface that can also post and edit a challenge card. */
interface FlipSurface extends GameSurface {
  /**
   * Posts a card. Mentions stay suppressed except for `mentions`, the only users it may ping.
   */
  reply(card: ContainerBuilder, mentions?: string[]): Promise<Message>;
  /** Replaces the card posted by `reply`. */
  edit(card: ContainerBuilder): Promise<unknown>;
}

type Opponent = { id: string; bot: boolean } | null;

const mentionOnly = (mentions?: string[]) =>
  mentions ? { allowedMentions: { users: mentions } } : {};

export class CoinflipCommand extends Command {
  public constructor(context: Command.LoaderContext) {
    super(context, {
      name: 'coinflip',
      description: 'Flip a coin for coins',
      aliases: ['cf', 'flip'],
      runIn: CommandOptionsRunTypeEnum.GuildAny,
    });
  }

  public override registerApplicationCommands(registry: Command.Registry) {
    const withOptions = (sub: SlashCommandSubcommandBuilder) =>
      sub
        .addStringOption((option) =>
          option
            .setName('bet')
            .setDescription('Coins to bet: 10 to 10,000, all, half or 2.5k (default: 10)'),
        )
        .addStringOption((option) =>
          option
            .setName('side')
            .setDescription('Your call (default: heads)')
            .addChoices({ name: 'Heads', value: 'heads' }, { name: 'Tails', value: 'tails' }),
        );

    registry.registerChatInputCommand((builder) =>
      builder
        .setName(this.name)
        .setDescription(this.description)
        .setIntegrationTypes(...serverOnly.integrationTypes)
        .setContexts(...serverOnly.contexts)
        .addSubcommand((sub) =>
          withOptions(sub.setName('bot').setDescription('Flip against the bot')),
        )
        .addSubcommand((sub) =>
          withOptions(
            sub
              .setName('challenge')
              .setDescription('Challenge a member to a coinflip')
              .addUserOption((option) =>
                option.setName('opponent').setDescription('Who to challenge').setRequired(true),
              ),
          ),
        )
        .addSubcommand((sub) =>
          withOptions(sub.setName('open').setDescription('Open a coinflip anyone can accept')),
        ),
    );
    registry.registerContextMenuCommand((builder) =>
      builder
        .setName(challengeMenu)
        .setType(ApplicationCommandType.User)
        .setIntegrationTypes(...serverOnly.integrationTypes)
        .setContexts(...serverOnly.contexts),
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
    const rest = (await args.restResult('string')).unwrapOr('');
    const surface = this.messageSurface(message);
    const parsed = parseFlipArgs(rest.split(/\s+/));
    if (parsed === undefined) {
      return surface.error(flipUsage(serverPrefix(message.guildId)));
    }

    try {
      if (parsed.mode === 'bot') {
        return await this.flipBot(surface, parsed.bet, parsed.side);
      }
      let opponent: Opponent = null;
      if (parsed.opponentId !== undefined) {
        // Only a member of this guild can be challenged: anyone else is never pinged.
        const member = message.guild
          ? await message.guild.members.fetch(parsed.opponentId).catch(() => null)
          : null;
        if (!member) {
          return surface.error(memberNotFound);
        }
        opponent = { id: member.id, bot: member.user.bot };
      }
      return await this.challenge(surface, parsed.mode, opponent, parsed.bet, parsed.side);
    } catch (error) {
      const text = flipErrorText(error);
      if (text === undefined) {
        throw error;
      }
      return surface.error(text);
    }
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
    const requested = interaction.options.getString('side');
    const side: FlipSide = flipSides.find((value) => value === requested) ?? 'heads';
    const surface = this.interactionSurface(interaction);

    try {
      const subcommand = interaction.options.getSubcommand();
      if (subcommand === 'bot') {
        return await this.flipBot(surface, bet, side);
      }
      const mode = subcommand === 'open' ? 'open' : 'challenge';
      let opponent: Opponent = null;
      if (mode === 'challenge') {
        // As with the prefix command, only a member of this server is challenged and pinged.
        if (!interaction.options.getMember('opponent')) return surface.error(memberNotFound);
        const user = interaction.options.getUser('opponent', true);
        opponent = { id: user.id, bot: user.bot };
      }
      return await this.challenge(surface, mode, opponent, bet, side);
    } catch (error) {
      const text = flipErrorText(error);
      if (text === undefined) {
        throw error;
      }
      return surface.error(text);
    }
  }

  /** A challenge to the clicked member, with the default bet and side. */
  public override async contextMenuRun(interaction: Command.ContextMenuCommandInteraction) {
    if (!interaction.isUserContextMenuCommand()) return;
    const denied = gameChannelDenied(
      this.container.db,
      interaction.guildId as string,
      interaction.channelId,
      interaction.channel,
    );
    if (denied) return interaction.reply(errorReply(denied));
    const surface = this.interactionSurface(interaction);
    const { targetUser, targetMember } = interaction;
    // As with the prefix command, someone who left the server is never pinged.
    if (!targetMember) return surface.error(memberNotFound);

    try {
      const opponent: Opponent = { id: targetUser.id, bot: targetUser.bot };
      return await this.challenge(surface, 'challenge', opponent, undefined, 'heads');
    } catch (error) {
      const text = flipErrorText(error);
      if (text === undefined) {
        throw error;
      }
      return surface.error(text);
    }
  }

  private interactionSurface(
    interaction: ChatInputCommandInteraction | UserContextMenuCommandInteraction,
  ): FlipSurface {
    return {
      ...interactionSurface(interaction),
      reply: async (card, mentions) => {
        const { resource } = await interaction.reply({
          ...cardReply(card),
          ...mentionOnly(mentions),
          withResponse: true,
        });
        return resource?.message ?? interaction.fetchReply();
      },
      edit: (card) => interaction.editReply(cardReply(card)),
    };
  }

  private messageSurface(message: Message): FlipSurface {
    let sent: Message | undefined;
    return {
      ...messageSurface(message),
      reply: async (card, mentions) => {
        sent = await message.reply({ ...cardReply(card), ...mentionOnly(mentions) });
        return sent;
      },
      edit: async (card) => {
        if (!sent) {
          throw new Error('no reply to edit');
        }
        return sent.edit(cardReply(card));
      },
    };
  }

  private async flipBot(surface: FlipSurface, bet: string | undefined, side: FlipSide) {
    const { userId, guildId } = surface;
    return runAnimatedGame({
      settle: () => settleBotFlip(this.container.db, { guildId, userId, bet, side }, Date.now()),
      errorText: flipErrorText,
      reject: (text) => surface.error(text),
      show: (flip) =>
        play(surface.display, botFlipFrames(userId, flip), botFlipCard(userId, flip), {
          channelId: surface.channelId,
        }),
    });
  }

  private async challenge(
    surface: FlipSurface,
    mode: 'challenge' | 'open',
    opponent: Opponent,
    bet: string | undefined,
    side: FlipSide,
  ) {
    const challengerId = surface.userId;
    if (opponent?.id === challengerId) {
      return surface.error(cannotChallengeSelf);
    }
    if (opponent?.bot) {
      return surface.error(cannotChallengeBot);
    }

    // Held until the row exists: the card is sent first, so the cap would otherwise be racy.
    const release = reserveChallengeSlot(surface.guildId, challengerId);
    try {
      // Nothing is escrowed: the stake is only checked here and debited when someone accepts.
      const now = Date.now();
      const wallet = getOrCreateWallet(this.container.db, surface.guildId, challengerId, now);
      const amount = parseBet(bet?.trim() || String(wager.defaultBet), wallet.balance, wager);
      const view: ChallengeView = {
        challengerId,
        opponentId: opponent?.id,
        bet: amount,
        side,
        expiresAt: now + coinflip.expiryMs[mode],
      };

      // Only a named opponent is pinged; an open challenge pings nobody.
      const sent = await surface.reply(challengeCard(view), opponent ? [opponent.id] : undefined);
      trackChallengeCard(surface.guildId, surface.channelId, sent.id, view, surface.edit);
    } finally {
      release();
    }
  }
}
