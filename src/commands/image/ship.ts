import { type Args, Command } from '@sapphire/framework';
import { ApplicationCommandType, type ChatInputCommandInteraction, type Message } from 'discord.js';
import {
  imageCooldown,
  limits,
  messages,
  repliedMessage,
  replyWithImage,
} from '../../features/imaging/index.js';
import { runPrefixImage } from '../../features/imaging/prefix-command.js';
import { everywhere } from '../../features/install/index.js';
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
    return imageCooldown(this, interaction.user.id, async () => {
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
    });
  }

  public override async contextMenuRun(interaction: Command.ContextMenuCommandInteraction) {
    return imageCooldown(this, interaction.user.id, async () => {
      if (!interaction.isUserContextMenuCommand()) return;
      const first = partyOf(interaction.user, interaction.member);
      const second = partyOf(interaction.targetUser, interaction.targetMember);
      await interaction.deferReply();
      return replyWithImage(interaction, () => produceShip(first, second, interaction.user.id));
    });
  }

  public override async messageRun(message: Message, args: Args) {
    return runPrefixImage(message, args, {
      usage: shipUsage,
      parse: (rest) => parseUserArgs(rest, 2),
      // Two users ship each other; one ships them with the author; none ships the author with the
      // author of the replied-to message.
      inputs: async (parsed): Promise<{ parties: [Party, Party] } | { error: string | null }> => {
        const named: Party[] = [];
        for (const id of parsed.userIds) {
          const party = await partyById(message, id);
          if (!party) return { error: messages.userNotFound };
          named.push(party);
        }
        const [one, two] = named;
        if (one && two) return { parties: [one, two] };
        if (one) return { parties: [await authorParty(message), one] };
        if (message.reference?.messageId) {
          const target = await repliedMessage(message);
          if (!target) return { error: messages.messageNotFound };
          return { parties: [await authorParty(message), await authorParty(target)] };
        }
        return { error: null };
      },
      produce: (_parsed, { parties }) => produceShip(parties[0], parties[1], message.author.id),
    });
  }
}
