import { type Args, Command } from '@sapphire/framework';
import type { ChatInputCommandInteraction, Message } from 'discord.js';
import {
  canAttachFiles,
  commandRemainder,
  imageCooldown,
  keepImageCooldown,
  limits,
  messages,
  prefixImageError,
  prefixImageFailure,
  prefixImageUsage,
  prefixTyping,
  repliedMessage,
  replyWithImage,
} from '../../features/imaging/index.js';
import { prefixImageGuard } from '../../features/imaging/prefix-command.js';
import { botMissing, everywhere } from '../../features/install/index.js';
import { serverPrefix } from '../../features/settings/prefix.js';
import {
  type ActionCounter,
  actionInfo,
  actionNames,
  actUsage,
  authorParty,
  isActionName,
  type Party,
  pairCounts,
  pairStatsText,
  parseActArgs,
  partyById,
  partyOf,
  produceAction,
} from '../../features/social/index.js';
import { accents, card, cardReply, errorReply } from '../../features/ui/index.js';

/** What `/act stats` answers where nothing is counted. */
const statsNeedServer = 'Action counts are kept per server, in servers with Tincazz.';

/**
 * `/act <action> user:` and `?act <action> @user`, with every action also its own prefix command
 * (`?hug @user`, `?bonk @user`...): a short animated GIF of the two avatars, counted per server.
 * `/act stats` (`?act stats`) shows the counts between two members.
 */
export class ActCommand extends Command {
  public constructor(context: Command.LoaderContext) {
    super(context, {
      name: 'act',
      description: 'Hug, kiss, slap, bonk and more: an animated GIF with someone',
      aliases: [...actionNames],
      cooldownDelay: limits.cooldownMs,
    });
  }

  public override registerApplicationCommands(registry: Command.Registry) {
    registry.registerChatInputCommand((builder) => {
      builder
        .setName(this.name)
        .setDescription(this.description)
        .setIntegrationTypes(...everywhere.integrationTypes)
        .setContexts(...everywhere.contexts);
      for (const action of actionNames) {
        builder.addSubcommand((sub) =>
          sub
            .setName(action)
            .setDescription(actionInfo[action].description)
            .addUserOption((option) =>
              option.setName('user').setDescription('Who to do it to').setRequired(true),
            ),
        );
      }
      builder.addSubcommand((sub) =>
        sub
          .setName('stats')
          .setDescription('How often two members hugged, slapped... each other in this server')
          .addUserOption((option) =>
            option.setName('user').setDescription('Whose counts').setRequired(true),
          )
          .addUserOption((option) =>
            option.setName('other').setDescription('With this user (default: you)'),
          ),
      );
      return builder;
    });
  }

  /** The bot as a party, when it is logged in (it stands in for a kind action done to yourself). */
  private botParty(): Party | null {
    const user = this.container.client.user;
    return user ? partyOf(user) : null;
  }

  /** Counting happens only in a server with the bot: never in DMs or a user-install server. */
  private counter(interaction: ChatInputCommandInteraction | Message): ActionCounter | null {
    if (interaction.guildId === null) return null;
    if ('commandName' in interaction && botMissing(interaction)) return null;
    return { db: this.container.db, guildId: interaction.guildId };
  }

  public override async chatInputRun(interaction: ChatInputCommandInteraction) {
    return imageCooldown(this, interaction.user.id, async () => {
      const sub = interaction.options.getSubcommand();
      const user = partyOf(
        interaction.options.getUser('user', true),
        interaction.options.getMember('user'),
      );
      if (sub === 'stats') {
        // No image is made, so the cooldown is what spaces out the lookups.
        keepImageCooldown();
        const counter = this.counter(interaction);
        if (!counter) return interaction.reply(errorReply(statsNeedServer));
        const otherUser = interaction.options.getUser('other');
        const [first, second] = otherUser
          ? [user, partyOf(otherUser, interaction.options.getMember('other'))]
          : [partyOf(interaction.user, interaction.member), user];
        const counts = pairCounts(counter.db, counter.guildId, first.id, second.id);
        return interaction.reply(
          cardReply(card(accents.brand, pairStatsText(first, second, counts))),
        );
      }
      if (!isActionName(sub)) return;
      const actor = partyOf(interaction.user, interaction.member);
      const counter = this.counter(interaction);
      await interaction.deferReply();
      return replyWithImage(interaction, () =>
        produceAction(sub, actor, user, this.botParty(), interaction.user.id, counter),
      );
    });
  }

  public override async messageRun(message: Message, args: Args) {
    return imageCooldown(this, message.author.id, async () => {
      if (!prefixImageGuard(message, args)) return;
      const prefix = serverPrefix(message.guildId);
      const invoked = args.commandContext.commandName;
      const parsed = parseActArgs(invoked, commandRemainder(message.content, prefix, invoked));
      if ('error' in parsed) return message.reply(prefixImageUsage(actUsage(prefix)));
      // Stats make no image: the cooldown is what spaces out the lookups below.
      if ('stats' in parsed) keepImageCooldown();

      // The other side: named users, else the author of the replied-to message.
      const named: Party[] = [];
      for (const id of 'stats' in parsed ? parsed.userIds : parsed.userId ? [parsed.userId] : []) {
        const party = await partyById(message, id);
        if (!party) return message.reply(prefixImageError(messages.userNotFound));
        named.push(party);
      }
      if (named.length === 0 && message.reference?.messageId) {
        const replied = await repliedMessage(message);
        if (!replied) return message.reply(prefixImageError(messages.messageNotFound));
        named.push(await authorParty(replied));
      }
      const [one, two] = named;
      if (!one) return message.reply(prefixImageUsage(actUsage(prefix)));
      const author = await authorParty(message);

      if ('stats' in parsed) {
        const [first, second] = two ? [one, two] : [author, one];
        const counts = pairCounts(this.container.db, message.guildId, first.id, second.id);
        return message.reply({
          ...cardReply(card(accents.brand, pairStatsText(first, second, counts))),
          allowedMentions: { parse: [] },
        });
      }

      if (!(await canAttachFiles(message))) {
        return message.reply(prefixImageError(messages.noAttachFiles));
      }
      await prefixTyping(message);
      const result = await produceAction(
        parsed.action,
        author,
        one,
        this.botParty(),
        message.author.id,
        this.counter(message),
      );
      if ('file' in result) {
        return message.reply({ content: result.content, files: [result.file] });
      }
      return message.reply(prefixImageFailure(result, actUsage(prefix)));
    });
  }
}
