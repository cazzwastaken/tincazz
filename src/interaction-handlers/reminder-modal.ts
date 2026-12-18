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
  remindMessages,
  saveReminder,
} from '../features/reminders/index.js';
import { serverPrefix } from '../features/settings/prefix.js';
import { cardReply, errorReply } from '../features/ui/index.js';

/** An optional text input's value; '' when Discord leaves an unfilled one out. */
function optionalText(interaction: ModalSubmitInteraction, customId: string): string {
  try {
    return interaction.fields.getTextInputValue(customId) ?? '';
  } catch {
    return '';
  }
}

/**
 * The modal of the "Remind me" message menu. A utility: it works in DMs and in servers without
 * the bot. The custom ID comes back from the client, so only its message ID is used, and only when
 * its channel is the one the modal was sent from: the link, the target and the channel checks come
 * from the interaction, as for `/remind set` without `where`. The menu cannot choose a DM, so a
 * channel it cannot post in sends the reminder by DM instead of refusing. Every reply is private.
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
    // A genuine modal is submitted in the channel of the message it was opened on.
    if (!source || source.channelId !== interaction.channelId) return this.none();
    return this.some(source.messageId);
  }

  public override async run(interaction: ModalSubmitInteraction, messageId: string) {
    const { channelId } = interaction;
    if (!channelId) return;
    const delay = parseReminderDelay(
      interaction.fields.getTextInputValue(reminderModalFields.when),
    );
    if ('error' in delay) return interaction.reply(errorReply(delay.error));
    // The note is optional: the link says what the reminder is about.
    const note = optionalText(interaction, reminderModalFields.note).trim();
    const text = note === '' ? { text: '' } : checkReminderText(note, 'slash');
    if ('error' in text) return interaction.reply(errorReply(text.error));

    const { guild } = interaction;
    let chosen = chooseTarget({
      // A server without the bot has a guild ID but no guild.
      inBotGuild: guild !== null,
      guildId: interaction.guildId,
      channelId,
      requested: null,
    });
    if ('error' in chosen) return interaction.reply(errorReply(chosen.error));
    let fallback: string | undefined;
    if (chosen.target === 'channel' && guild) {
      const channel = interaction.channel ?? guild.channels.cache.get(channelId);
      const problem = channelProblem(
        channel && !channel.isDMBased() ? channel : null,
        interaction.inCachedGuild() ? interaction.member : null,
        guild.members.me,
        serverPrefix(interaction.guildId),
      );
      if (problem) {
        chosen = { target: 'dm', guildId: null, channelId: null };
        fallback =
          problem.kind === 'owner'
            ? remindMessages.menuYouCannotPost
            : remindMessages.menuBotCannotPost;
      }
    }

    const saved = saveReminder(
      this.container.db,
      'menu',
      {
        userId: interaction.user.id,
        text: text.text,
        sourceUrl: messageLink(interaction.guildId, channelId, messageId),
        ...chosen,
        delayMs: delay.ms,
        intervalMs: null,
      },
      fallback,
    );
    return interaction.reply(
      saved.ok ? cardReply(saved.card, { ephemeral: true }) : errorReply(saved.error),
    );
  }
}
