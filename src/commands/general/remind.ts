import { type Args, Command } from '@sapphire/framework';
import type {
  AutocompleteInteraction,
  ChatInputCommandInteraction,
  GuildBasedChannel,
  GuildMember,
  Message,
} from 'discord.js';
import { everywhere } from '../../features/install/index.js';
import {
  cancellableReminders,
  cancelReminder,
  channelBlocker,
  checkReminderText,
  chooseTarget,
  createdCard,
  createReminder,
  listCard,
  logReminderCreated,
  type NewReminder,
  oneLine,
  parseReminderDelay,
  parseReminderInterval,
  parseRemindPrefix,
  pendingReminders,
  reminderLimits,
  remindMessages,
} from '../../features/reminders/index.js';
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

/** What blocks a channel reminder at creation, as the reply's text; null when it can be posted. */
function channelProblem(
  channel: GuildBasedChannel | null,
  owner: GuildMember | null,
  me: GuildMember | null,
): string | null {
  // An uncached channel or bot member could not be posted in at delivery either.
  if (!channel || !me) return remindMessages.botCannotPost;
  const blocker = channelBlocker(channel, owner, me);
  if (blocker === 'bot') return remindMessages.botCannotPost;
  if (blocker === 'owner') return remindMessages.youCannotPost;
  return null;
}

type Saved = { ok: true; card: ReturnType<typeof createdCard> } | { ok: false; error: string };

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
                .setMaxLength(40),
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
                .setMaxLength(40),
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
      );
      if (problem) return interaction.reply(errorReply(problem));
    }

    const saved = this.save('slash', {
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
    const parsed = parseRemindPrefix(rest);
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
      const problem = channelProblem(message.channel, message.member, message.guild.members.me);
      if (problem) return message.reply(messageErrorReply(problem));
    }

    const saved = this.save('prefix', {
      userId,
      text: parsed.text,
      sourceUrl: null,
      ...chosen,
      delayMs: parsed.delayMs,
      intervalMs: null,
    });
    return message.reply(saved.ok ? cardReply(saved.card) : messageErrorReply(saved.error));
  }

  /** The one place a reminder is created, for every way of setting one. */
  private save(via: 'slash' | 'prefix', input: NewReminder): Saved {
    const result = createReminder(this.container.db, input, Date.now());
    if (!result.ok) return { ok: false, error: remindMessages.cap };
    logReminderCreated(result.reminder, via);
    return { ok: true, card: createdCard(result.reminder) };
  }
}
