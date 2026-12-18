import { type Args, Command } from '@sapphire/framework';
import {
  ApplicationCommandType,
  type AutocompleteInteraction,
  type ChatInputCommandInteraction,
  LabelBuilder,
  type Message,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
} from 'discord.js';
import { everywhere } from '../../features/install/index.js';
import {
  cancellableReminders,
  cancelReminder,
  channelProblem,
  checkReminderText,
  chooseTarget,
  encodeReminderModalId,
  listCard,
  oneLine,
  parseReminderDelay,
  parseReminderInterval,
  parseRemindPrefix,
  pendingReminders,
  reminderLimits,
  reminderModalFields,
  remindMessages,
  saveReminder,
} from '../../features/reminders/index.js';
import { serverPrefix } from '../../features/settings/prefix.js';
import {
  accents,
  card,
  cardReply,
  errorReply,
  messageErrorReply,
} from '../../features/ui/index.js';

/** The most rows autocomplete reads before filtering by what was typed. */
const autocompleteScan = 200;
/** Discord's limit for an autocomplete choice's name. */
const choiceNameMax = 100;
/** The longest duration text taken (`in`, `every` and the "Remind me" modal's when). */
const durationMaxLength = 40;
/** The name of the message context menu command (right-click a message > Apps). */
const remindMessageMenu = 'Remind me';

export class RemindCommand extends Command {
  public constructor(context: Command.LoaderContext) {
    super(context, {
      name: 'remind',
      description: 'Set, list or cancel personal reminders',
      cooldownDelay: 3_000,
    });
  }

  public override registerApplicationCommands(registry: Command.Registry) {
    registry.registerChatInputCommand((builder) =>
      builder
        .setName(this.name)
        .setDescription(this.description)
        .setIntegrationTypes(...everywhere.integrationTypes)
        .setContexts(...everywhere.contexts)
        .addSubcommand((sub) =>
          sub
            .setName('set')
            .setDescription('Set a reminder')
            .addStringOption((option) =>
              option
                .setName('in')
                .setDescription('When: 10m, 2h, 1h30m or 3d (1 minute to 365 days)')
                .setRequired(true)
                .setMaxLength(durationMaxLength),
            )
            .addStringOption((option) =>
              option
                .setName('text')
                .setDescription('What to remind you of')
                .setRequired(true)
                .setMaxLength(reminderLimits.maxTextLength),
            )
            .addStringOption((option) =>
              option
                .setName('where')
                .setDescription('Where to remind you (default: here in a server with Tincazz)')
                .addChoices(
                  { name: 'This channel', value: 'channel' },
                  { name: 'By DM', value: 'dm' },
                ),
            )
            .addStringOption((option) =>
              option
                .setName('every')
                .setDescription('Repeat: 1h, 1d or 1w (1 hour to 365 days)')
                .setMaxLength(durationMaxLength),
            ),
        )
        .addSubcommand((sub) => sub.setName('list').setDescription('Your pending reminders'))
        .addSubcommand((sub) =>
          sub
            .setName('cancel')
            .setDescription('Cancel a reminder')
            .addIntegerOption((option) =>
              option
                .setName('id')
                .setDescription('The reminder number')
                .setRequired(true)
                .setMinValue(1)
                .setAutocomplete(true),
            ),
        ),
    );
    registry.registerContextMenuCommand((builder) =>
      builder
        .setName(remindMessageMenu)
        .setType(ApplicationCommandType.Message)
        .setIntegrationTypes(...everywhere.integrationTypes)
        .setContexts(...everywhere.contexts),
    );
  }

  /**
   * "Remind me" on a message: asks when in a modal (no defer: a modal must be the first response).
   * The modal's ID carries only the channel and message, for the jump link: the message's content
   * is never read or stored. `reminder-modal.ts` creates the reminder.
   */
  public override async contextMenuRun(interaction: Command.ContextMenuCommandInteraction) {
    if (!interaction.isMessageContextMenuCommand()) return;
    const modal = new ModalBuilder()
      .setCustomId(encodeReminderModalId(interaction.channelId, interaction.targetId))
      .setTitle('Remind me')
      .addLabelComponents(
        new LabelBuilder()
          .setLabel('When')
          .setDescription('10m, 2h, 1h30m or 3d (1 minute to 365 days)')
          .setTextInputComponent(
            new TextInputBuilder()
              .setCustomId(reminderModalFields.when)
              .setStyle(TextInputStyle.Short)
              .setRequired(true)
              .setMaxLength(durationMaxLength),
          ),
        new LabelBuilder()
          .setLabel('Note')
          .setDescription('Optional: the reminder links to the message either way')
          .setTextInputComponent(
            new TextInputBuilder()
              .setCustomId(reminderModalFields.note)
              .setStyle(TextInputStyle.Paragraph)
              .setRequired(false)
              .setMaxLength(reminderLimits.maxTextLength),
          ),
      );
    return interaction.showModal(modal);
  }

  public override async chatInputRun(interaction: ChatInputCommandInteraction) {
    const subcommand = interaction.options.getSubcommand();
    const userId = interaction.user.id;
    if (subcommand === 'list') {
      const rows = pendingReminders(this.container.db, userId);
      return interaction.reply(cardReply(listCard(rows, Date.now()), { ephemeral: true }));
    }
    if (subcommand === 'cancel') {
      const id = interaction.options.getInteger('id', true);
      return cancelReminder(this.container.db, userId, id)
        ? interaction.reply(
            cardReply(card(accents.brand, remindMessages.cancelled(id)), { ephemeral: true }),
          )
        : interaction.reply(errorReply(remindMessages.notYours(id)));
    }

    const delay = parseReminderDelay(interaction.options.getString('in', true));
    if ('error' in delay) return interaction.reply(errorReply(delay.error));
    const every = interaction.options.getString('every');
    const interval = every === null ? null : parseReminderInterval(every);
    if (interval && 'error' in interval) return interaction.reply(errorReply(interval.error));
    const text = checkReminderText(interaction.options.getString('text', true), 'slash');
    if ('error' in text) return interaction.reply(errorReply(text.error));

    const requested = interaction.options.getString('where');
    const { guild } = interaction;
    const chosen = chooseTarget({
      // `inCachedGuild` is not enough: a server without the bot has a guild ID but no guild.
      inBotGuild: guild !== null,
      guildId: interaction.guildId,
      channelId: interaction.channelId,
      requested: requested === 'dm' || requested === 'channel' ? requested : null,
    });
    if ('error' in chosen) return interaction.reply(errorReply(chosen.error));
    if (chosen.target === 'channel' && guild) {
      const channel = interaction.channel ?? guild.channels.cache.get(interaction.channelId);
      const problem = channelProblem(
        channel && !channel.isDMBased() ? channel : null,
        interaction.inCachedGuild() ? interaction.member : null,
        guild.members.me,
        serverPrefix(interaction.guildId),
      );
      if (problem) return interaction.reply(errorReply(problem.message));
    }

    const saved = saveReminder(this.container.db, 'slash', {
      userId,
      text: text.text,
      sourceUrl: null,
      ...chosen,
      delayMs: delay.ms,
      intervalMs: interval?.ms ?? null,
    });
    return interaction.reply(
      saved.ok ? cardReply(saved.card, { ephemeral: true }) : errorReply(saved.error),
    );
  }

  /** Offers the user's own pending and delivered reminders as `#id · text`. */
  public override async autocompleteRun(interaction: AutocompleteInteraction) {
    const typed = String(interaction.options.getFocused()).trim().toLowerCase();
    const choices = cancellableReminders(this.container.db, interaction.user.id, autocompleteScan)
      .map((row) => {
        const name = oneLine(`#${row.id} · ${row.text.trim() || 'a message'}`, choiceNameMax);
        return { name, value: row.id };
      })
      .filter((choice) => typed === '' || choice.name.toLowerCase().includes(typed))
      .slice(0, 25);
    return interaction.respond(choices);
  }

  public override async messageRun(message: Message, args: Args) {
    // Prefix commands only run in servers with the bot; DMs and the like have `/remind`.
    if (!message.inGuild()) return;
    // The raw text after the command: Sapphire's own `rest` drops quotes from the reminder text.
    const { commandPrefix, commandName } = args.commandContext;
    const rest = message.content.slice(commandPrefix.length).trimStart().slice(commandName.length);
    const parsed = parseRemindPrefix(rest, serverPrefix(message.guildId));
    const userId = message.author.id;
    switch (parsed.kind) {
      case 'error':
        return message.reply(messageErrorReply(parsed.message));
      case 'list':
        // Never list here: DM reminders set elsewhere would show in this channel.
        return message.reply(cardReply(card(accents.brand, remindMessages.listPointer)));
      case 'cancel':
        return cancelReminder(this.container.db, userId, parsed.id)
          ? message.reply(cardReply(card(accents.brand, remindMessages.cancelled(parsed.id))))
          : message.reply(messageErrorReply(remindMessages.notYours(parsed.id)));
      case 'set':
        break;
    }

    const chosen = chooseTarget({
      inBotGuild: true,
      guildId: message.guildId,
      channelId: message.channelId,
      requested: parsed.where,
    });
    if ('error' in chosen) return message.reply(messageErrorReply(chosen.error));
    if (chosen.target === 'channel') {
      const problem = channelProblem(
        message.channel,
        message.member,
        message.guild.members.me,
        serverPrefix(message.guildId),
      );
      if (problem) return message.reply(messageErrorReply(problem.message));
    }

    const saved = saveReminder(this.container.db, 'prefix', {
      userId,
      text: parsed.text,
      sourceUrl: null,
      ...chosen,
      delayMs: parsed.delayMs,
      intervalMs: null,
    });
    return message.reply(saved.ok ? cardReply(saved.card) : messageErrorReply(saved.error));
  }
}
