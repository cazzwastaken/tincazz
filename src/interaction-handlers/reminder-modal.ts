import { InteractionHandler, InteractionHandlerTypes } from '@sapphire/framework';
import type { ModalSubmitInteraction } from 'discord.js';
import {
  channelProblem,
  checkReminderText,
  chooseTarget,
  decodeReminderModalId,
  messageLink,
  parseReminderDelay,
  reminderModalFields,
  saveReminder,
} from '../features/reminders/index.js';
import { cardReply, errorReply } from '../features/ui/index.js';

type Source = { channelId: string; messageId: string };

/**
 * The modal of the "Remind me" message menu. A utility: it works in DMs and in servers without
 * the bot. The custom ID only builds the jump link; the target and the channel checks come from
 * the interaction, as for `/remind set` without `where`. Every reply is private.
 */
export class ReminderModalHandler extends InteractionHandler {
  public constructor(
    context: InteractionHandler.LoaderContext,
    options: InteractionHandler.Options,
  ) {
    super(context, { ...options, interactionHandlerType: InteractionHandlerTypes.ModalSubmit });
  }

  public override parse(interaction: ModalSubmitInteraction) {
    const source = decodeReminderModalId(interaction.customId);
    return source ? this.some<Source>(source) : this.none();
  }

  public override async run(interaction: ModalSubmitInteraction, source: Source) {
    const delay = parseReminderDelay(
      interaction.fields.getTextInputValue(reminderModalFields.when),
    );
    if ('error' in delay) return interaction.reply(errorReply(delay.error));
    // The note is optional: the link says what the reminder is about.
    const note = interaction.fields.getTextInputValue(reminderModalFields.note).trim();
    const text = note === '' ? { text: '' } : checkReminderText(note, 'slash');
    if ('error' in text) return interaction.reply(errorReply(text.error));

    const { guild } = interaction;
    const chosen = chooseTarget({
      // A server without the bot has a guild ID but no guild.
      inBotGuild: guild !== null,
      guildId: interaction.guildId,
      channelId: interaction.channelId,
      requested: null,
    });
    if ('error' in chosen) return interaction.reply(errorReply(chosen.error));
    if (chosen.target === 'channel' && guild && interaction.channelId) {
      const channel = interaction.channel ?? guild.channels.cache.get(interaction.channelId);
      const problem = channelProblem(
        channel && !channel.isDMBased() ? channel : null,
        interaction.inCachedGuild() ? interaction.member : null,
        guild.members.me,
      );
      if (problem) return interaction.reply(errorReply(problem));
    }

    const saved = saveReminder(this.container.db, 'menu', {
      userId: interaction.user.id,
      text: text.text,
      sourceUrl: messageLink(interaction.guildId, source.channelId, source.messageId),
      ...chosen,
      delayMs: delay.ms,
      intervalMs: null,
    });
    return interaction.reply(
      saved.ok ? cardReply(saved.card, { ephemeral: true }) : errorReply(saved.error),
    );
  }
}
