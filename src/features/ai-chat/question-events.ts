import type { DbOrTx } from '../../db/index.js';
import { ownWords } from './answer-buttons.js';
import { aiChat } from './config.js';
import { editPayload } from './edit.js';
import { forgetQuestions, turnForQuestion } from './history.js';
import { parseQuestion, truncateChars } from './mention.js';
import type { ReplyOptions } from './reply-options.js';
import type { AiChatDeps, AiChatMessage, AnswerOutcome } from './respond.js';
import { answerMention } from './respond.js';
import { markQuestionsGone } from './taken-back.js';

/**
 * A member deleted messages: the answers to any of them go too, with their stored turns, so a
 * question taken back leaves nothing of itself behind. A delete that fails (the answer is already
 * gone, or the bot lost access) is ignored. Returns how many answers there were.
 */
export async function forgetDeletedQuestions(
  db: DbOrTx,
  guildId: string,
  questionIds: readonly string[],
  deleteAnswer: (channelId: string, answerId: string) => Promise<unknown>,
): Promise<number> {
  // One still being answered has no turn yet: its answer is deleted once posted (`respond.ts`).
  markQuestionsGone(questionIds);
  const answers = forgetQuestions(db, guildId, questionIds);
  await Promise.allSettled(answers.map((answer) => deleteAnswer(answer.channelId, answer.replyId)));
  return answers.length;
}

/** The channels the bot can reach (discord.js `client.channels`). */
export interface ChannelLookup {
  fetch(id: string): Promise<unknown>;
}

/** Deletes one of the bot's own answers. It is not a member's message, so no log is involved. */
export async function deleteAnswer(
  channels: ChannelLookup,
  channelId: string,
  answerId: string,
): Promise<void> {
  const channel = (await channels.fetch(channelId).catch(() => null)) as {
    isTextBased?: () => boolean;
    messages?: { delete(id: string): Promise<unknown> };
  } | null;
  if (channel?.isTextBased?.() && channel.messages) await channel.messages.delete(answerId);
}

/** Whether a member message has a remembered answer, before anything is fetched for it. */
export function isAnsweredQuestion(
  db: DbOrTx,
  questionId: string,
  guildId: string,
  now: number = Date.now(),
): boolean {
  return turnForQuestion(db, questionId, { guildId, now }) !== undefined;
}

/** A posted answer that can be edited in place (discord.js `Message#edit`). */
export interface EditableAnswer {
  edit(options: unknown): Promise<unknown>;
}

export interface EditedQuestion {
  /** The question as it reads now. */
  message: AiChatMessage & { id: string };
  /** Its text before the edit, when Discord had the message cached. */
  previousContent?: string | null;
  /** Fetches the bot's answer to it, or undefined when that is gone. */
  fetchAnswer(answerId: string): Promise<EditableAnswer | undefined>;
}

/**
 * Why an edit was not answered again (`edited` when it was): not a remembered question, not a
 * change to its words, too late, or the answer is gone; otherwise the question path's own reason.
 */
export type EditOutcome = 'edited' | 'unchanged' | 'unknown' | 'late' | 'gone' | AnswerOutcome;

/**
 * A member fixed their question soon after asking: the answer is asked again and edited in place,
 * through the same checks, limits (a fresh question for the cooldown) and budget as any question.
 * A failure leaves the old answer as it is. Edits that leave the words alone (a link preview
 * arriving, a pin) change nothing.
 */
export async function answerEditedQuestion(
  edited: EditedQuestion,
  deps: AiChatDeps,
): Promise<EditOutcome> {
  const { message } = edited;
  const now = deps.now?.() ?? Date.now();
  if (!message.guildId || message.author.bot) return 'unknown';
  if (edited.previousContent != null && edited.previousContent === message.content) {
    return 'unchanged';
  }
  const turn = turnForQuestion(deps.db, message.id, { guildId: message.guildId, now });
  if (!turn || turn.userId !== message.author.id) return 'unknown';
  if (now - (message.createdTimestamp ?? 0) > aiChat.editWindowMs) return 'late';
  const words =
    parseQuestion(message.content, deps.botId) ??
    truncateChars(message.content.trim(), aiChat.maxQuestionChars).trimEnd();
  if (words === ownWords(turn.question)) return 'unchanged';
  const answer = await edited.fetchAnswer(turn.replyId).catch(() => undefined);
  if (!answer) return 'gone';
  const outcome = await answerMention(
    {
      ...readMessage(message),
      // The answer keeps its message, so the turn is recorded again under the same ID.
      reply: async (options: ReplyOptions) => {
        await answer.edit(editPayload(options));
        return { id: turn.replyId };
      },
    },
    deps,
    {
      // A question that replied to nothing continued `turn.parentId` (or nothing); one that replied
      // to a message is read again from that reply, as it was the first time.
      ...(message.reference?.messageId ? {} : { historyId: turn.parentId }),
      store: { parentId: turn.parentId },
      keepOnFailure: true,
    },
  );
  return outcome.status === 'answered' ? 'edited' : outcome;
}

/**
 * The parts of a message the question path reads, copied out: a discord.js message keeps several
 * of them behind getters, which a spread would lose.
 */
function readMessage(message: AiChatMessage & { id: string }): AiChatMessage {
  return {
    id: message.id,
    content: message.content,
    author: message.author,
    webhookId: message.webhookId ?? null,
    system: message.system ?? false,
    createdTimestamp: message.createdTimestamp ?? null,
    guildId: message.guildId,
    channelId: message.channelId,
    member: message.member ?? null,
    ...(message.askerRoles ? { askerRoles: message.askerRoles } : {}),
    ...(message.attachments ? { attachments: message.attachments } : {}),
    ...(message.embeds ? { embeds: message.embeds } : {}),
    ...(message.stickers ? { stickers: message.stickers } : {}),
    reference: message.reference ?? null,
    guild: message.guild ?? null,
    channel: message.channel,
    reply: message.reply.bind(message),
    ...(message.react ? { react: message.react.bind(message) } : {}),
    ...(message.fetchReference ? { fetchReference: message.fetchReference.bind(message) } : {}),
  };
}
