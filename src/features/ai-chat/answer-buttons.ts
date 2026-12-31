import type { ButtonInteraction } from 'discord.js';
import { aiChat, menuReplies } from './config.js';
import type { AnswerAction } from './custom-ids.js';
import { editPayload, privately } from './edit.js';
import { getTurn } from './history.js';
import { interactionAsMessage } from './interaction-message.js';
import { skippedText } from './menu.js';
import { type AiChatDeps, type AnswerOutcome, answerMention } from './respond.js';

/** A stored question without the `[replying to X: "..."]` excerpt put in front of it. */
export function ownWords(stored: string): string {
  if (!stored.startsWith('[replying to ')) return stored;
  const end = stored.lastIndexOf('"] ');
  return end === -1 ? stored : stored.slice(end + 3);
}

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
  // Regenerate asks the original question again, so its files are read again from the message the
  // answer replied to. A message that is gone costs the answer its files, not the answer itself.
  const original =
    action === 'redo' && typeof posted.fetchReference === 'function'
      ? await posted.fetchReference().catch(() => undefined)
      : undefined;
  const message = interactionAsMessage(interaction, channel.id, {
    ...(original?.attachments ? { attachments: original.attachments } : {}),
    ...(original?.embeds ? { embeds: original.embeds } : {}),
    ...(original?.stickers ? { stickers: original.stickers } : {}),
    reply: (options) =>
      // A message edit, not an interaction one: it can also clear a "no link embeds" flag.
      posted.edit(editPayload(options) as never),
  });
  const outcome = await answerMention(message, deps, {
    question: action === 'redo' ? turn.question : aiChat.shorterQuestion,
    // The gates read what the person wrote, not the excerpt of someone else's message in front of it.
    gateQuestion: ownWords(turn.question),
    viaInteraction: true,
    // `/explain` asks in the bot's words about someone else's message, also when regenerated.
    noLookups: action !== 'redo' || ownWords(turn.question) === aiChat.menu.question,
    // Regenerate starts from the turns before this one; Shorter needs this answer in front of it.
    historyId: action === 'redo' ? turn.parentId : turn.replyId,
    store: { parentId: turn.parentId, question: turn.question },
    keepOnFailure: true,
  }).catch((error: unknown): AnswerOutcome => {
    deps.logger.error(`AI chat button failed (${error instanceof Error ? error.name : 'error'})`);
    return { status: 'skipped', reason: 'failed' };
  });
  if (outcome.status === 'answered') return;
  return interaction.followUp(privately(skippedText(outcome.reason)));
}
