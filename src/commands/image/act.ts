import { type Args, Command } from '@sapphire/framework';
import type { ChatInputCommandInteraction, Message } from 'discord.js';
import { mentionLeftToAiChat } from '../../features/ai-chat/index.js';
import {
  canAttachFiles,
  commandPrefix,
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
import {
  type ActionName,
  actionInfo,
  actionNames,
  actUsage,
  authorParty,
  isActionName,
  type Party,
  parseActArgs,
  partyById,
  partyOf,
  produceAction,
} from '../../features/social/index.js';

/**
 * `/act <action> user:` and `?act <action> @user`, with every action also its own prefix command
 * (`?hug @user`, `?bonk @user`...): a short animated GIF of the two avatars.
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
      return builder;
    });
  }

  /** The bot as a party, when it is logged in (it stands in for a kind action done to yourself). */
  private botParty(): Party | null {
    const user = this.container.client.user;
    return user ? partyOf(user) : null;
  }

  public override async chatInputRun(interaction: ChatInputCommandInteraction) {
    const action = interaction.options.getSubcommand();
    if (!isActionName(action)) return;
    const actor = partyOf(interaction.user, interaction.member);
    const target = partyOf(
      interaction.options.getUser('user', true),
      interaction.options.getMember('user'),
    );
    await interaction.deferReply();
    return replyWithImage(interaction, () =>
      produceAction(action, actor, target, this.botParty(), interaction.user.id),
    );
  }

  public override async messageRun(message: Message, args: Args) {
    // Prefix commands need the bot in the server. A mention (`@Tincazz hug ...`) is left to AI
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
    const prefix = commandPrefix(this.container.client);
    const invoked = args.commandContext.commandName;
    const parsed = parseActArgs(invoked, commandRemainder(message.content, prefix, invoked));
    if ('error' in parsed) return message.reply(prefixImageUsage(actUsage(prefix)));
    const action: ActionName = parsed.action;

    // The target: a named user, else the author of the replied-to message.
    let target: Party | null;
    if (parsed.userId !== undefined) {
      target = await partyById(message, parsed.userId);
      if (!target) return message.reply(prefixImageError(messages.userNotFound));
    } else if (message.reference?.messageId) {
      const replied = await repliedMessage(message);
      if (!replied) return message.reply(prefixImageError(messages.messageNotFound));
      target = await authorParty(replied);
    } else {
      return message.reply(prefixImageUsage(actUsage(prefix)));
    }

    if ('sendTyping' in message.channel) {
      await message.channel.sendTyping().catch(() => undefined);
    }
    const actor = await authorParty(message);
    const result = await produceAction(action, actor, target, this.botParty(), message.author.id);
    if ('file' in result) {
      return message.reply({ content: result.content, files: [result.file] });
    }
    return message.reply(prefixImageFailure(result, actUsage(prefix)));
  }
}
