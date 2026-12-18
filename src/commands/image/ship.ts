import { type Args, Command } from '@sapphire/framework';
import { ApplicationCommandType, type ChatInputCommandInteraction, type Message } from 'discord.js';
import { mentionLeftToAiChat } from '../../features/ai-chat/index.js';
import {
  canAttachFiles,
  commandRemainder,
  limits,
  messages,
  prefixImageError,
  prefixImageFailure,
  prefixImageUsage,
  repliedMessage,
  replyWithImage,
} from '../../features/imaging/index.js';
import { everywhere } from '../../features/install/index.js';
import { serverPrefix } from '../../features/settings/prefix.js';
import {
  authorParty,
  type Party,
  parseUserArgs,
  partyById,
  partyOf,
  produceShip,
  shipUsage,
} from '../../features/social/index.js';

/** The name of the user context menu command (right-click a user > Apps). */
const shipMenu = 'Ship';

/** `/ship`, `?ship` and the "Ship" user menu: a love percentage for two people, as a card. */
export class ShipCommand extends Command {
  public constructor(context: Command.LoaderContext) {
    super(context, {
      name: 'ship',
      description: 'Ship two people: their love percentage, couple name and verdict',
      cooldownDelay: limits.cooldownMs,
    });
  }

  public override registerApplicationCommands(registry: Command.Registry) {
    registry.registerChatInputCommand((builder) =>
      builder
        .setName(this.name)
        .setDescription(this.description)
        .setIntegrationTypes(...everywhere.integrationTypes)
        .setContexts(...everywhere.contexts)
        .addUserOption((option) =>
          option.setName('user').setDescription('Who to ship').setRequired(true),
        )
        .addUserOption((option) =>
          option.setName('other').setDescription('Ship them with this user (default: you)'),
        ),
    );
    registry.registerContextMenuCommand((builder) =>
      builder
        .setName(shipMenu)
        .setType(ApplicationCommandType.User)
        .setIntegrationTypes(...everywhere.integrationTypes)
        .setContexts(...everywhere.contexts),
    );
  }

  public override async chatInputRun(interaction: ChatInputCommandInteraction) {
    const user = partyOf(
      interaction.options.getUser('user', true),
      interaction.options.getMember('user'),
    );
    const otherUser = interaction.options.getUser('other');
    // One user ships them with you (you first); two ship them with each other, in that order.
    const [first, second] = otherUser
      ? [user, partyOf(otherUser, interaction.options.getMember('other'))]
      : [partyOf(interaction.user, interaction.member), user];
    await interaction.deferReply();
    return replyWithImage(interaction, () => produceShip(first, second, interaction.user.id));
  }

  public override async contextMenuRun(interaction: Command.ContextMenuCommandInteraction) {
    if (!interaction.isUserContextMenuCommand()) return;
    const first = partyOf(interaction.user, interaction.member);
    const second = partyOf(interaction.targetUser, interaction.targetMember);
    await interaction.deferReply();
    return replyWithImage(interaction, () => produceShip(first, second, interaction.user.id));
  }

  public override async messageRun(message: Message, args: Args) {
    // Prefix commands need the bot in the server. A mention (`@Tincazz ship ...`) is left to AI
    // chat when AI chat answers there.
    if (!message.inGuild()) return;
    if (
      mentionLeftToAiChat(
        this.container.aiChat,
        this.container.db,
        message,
        args.commandContext.prefix,
      )
    ) {
      return;
    }
    if (!(await canAttachFiles(message))) {
      return message.reply(prefixImageError(messages.noAttachFiles));
    }
    const prefix = serverPrefix(message.guildId);
    const parsed = parseUserArgs(
      commandRemainder(message.content, prefix, args.commandContext.commandName),
      2,
    );
    if ('error' in parsed) return message.reply(prefixImageUsage(shipUsage(prefix)));

    // Two users ship each other; one ships them with the author; none ships the author with the
    // author of the replied-to message.
    let parties: [Party, Party];
    const named: Party[] = [];
    for (const id of parsed.userIds) {
      const party = await partyById(message, id);
      if (!party) return message.reply(prefixImageError(messages.userNotFound));
      named.push(party);
    }
    const [one, two] = named;
    if (one && two) {
      parties = [one, two];
    } else if (one) {
      parties = [await authorParty(message), one];
    } else if (message.reference?.messageId) {
      const target = await repliedMessage(message);
      if (!target) return message.reply(prefixImageError(messages.messageNotFound));
      parties = [await authorParty(message), await authorParty(target)];
    } else {
      return message.reply(prefixImageUsage(shipUsage(prefix)));
    }

    if ('sendTyping' in message.channel) {
      await message.channel.sendTyping().catch(() => undefined);
    }
    const result = await produceShip(parties[0], parties[1], message.author.id);
    if ('file' in result) {
      return message.reply({ content: result.content, files: [result.file] });
    }
    return message.reply(prefixImageFailure(result, shipUsage(prefix)));
  }
}
