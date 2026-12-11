import type { ButtonInteraction } from 'discord.js';
import { aiChat, menuReplies } from './config.js';
import { type AnswerAction, decodeAnswerAction } from './custom-ids.js';
import { editPayload } from './edit.js';
import { getTurn } from './history.js';
import { interactionAsMessage } from './interaction-message.js';
import { privately, skippedText } from './menu.js';
import { type AiChatDeps, answerMention } from './respond.js';

/** The action of a button under an answer, or undefined for any other button. */
export const answerActionOf = (customId: string): AnswerAction | undefined =>
  decodeAnswerAction(customId);

/**
 * The buttons under an answer: Regenerate asks the same question again from the same earlier
 * turns, Shorter asks the model to shorten this answer. Either edits the answer in place, only
 * for the person who asked, through the same checks, limits and budget as any question. A failure
 * leaves the answer as it is and says so privately.
 */
export async function answerAgain(
  interaction: ButtonInteraction,
  deps: AiChatDeps | undefined,
  action: AnswerAction,
  now: number = Date.now(),
) {
  const { guildId, channel, message: posted } = interaction;
  if (!deps || !guildId || !channel) return interaction.reply(privately(menuReplies.unavailable));
  const turn = getTurn(deps.db, posted.id, { guildId, now });
  if (!turn) return interaction.reply(privately(menuReplies.expired));
  if (turn.userId !== interaction.user.id) {
    return interaction.reply(privately(menuReplies.notYours));
  }

  // The answer can take far longer than the three seconds an interaction gets.
  await interaction.deferUpdate();
  const message = interactionAsMessage(interaction, channel.id, {
    reply: (options) =>
      // A message edit, not an interaction one: it can also clear a "no link embeds" flag.
      posted.edit({ ...editPayload(options), flags: options.flags ?? 0 } as never),
  });
  const outcome = await answerMention(message, deps, {
    question: action === 'redo' ? turn.question : aiChat.shorterQuestion,
    viaInteraction: true,
    // Regenerate starts from the turns before this one; Shorter needs this answer in front of it.
    historyId: action === 'redo' ? turn.parentId : turn.replyId,
    store: { parentId: turn.parentId, question: turn.question },
    keepOnFailure: true,
  });
  if (outcome.status === 'answered') return;
  return interaction.followUp(privately(skippedText(outcome.reason)));
}
