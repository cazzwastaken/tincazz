import { MessageReferenceType, PermissionFlagsBits } from 'discord.js';
import { helpClaimsMention, mentionHelpRest } from '../help/index.js';
import { isHoneypotChannel } from '../honeypot/index.js';
import { type AiChatFailure, logMod } from '../logs/index.js';
import { budgetState, claimBudgetNotice } from './budget.js';
import { aiChat, replies } from './config.js';
import { isTurn, latestTurn } from './history.js';
import {
  isMentioned,
  leadingCommandWord,
  parseQuestion,
  startsWithMention,
  truncateChars,
} from './mention.js';
import { replyOptions } from './reply-options.js';
import { aiChatAllowed, aiChatEnabled } from './store.js';
import type { AiChatDeps, AiChatMessage, AnswerOptions, SkipReason } from './types.js';

/**
 * Whether the person asking may read this channel's history themselves: the bot must not hand
 * them, or the provider, what they could not scroll back to. Unknown permissions count as allowed.
 */
export function askerCanRead(message: AiChatMessage): boolean {
  const permissions =
    message.askerPermissions ??
    (message.member && message.channel.permissionsFor
      ? message.channel.permissionsFor(message.member as never)
      : null);
  return permissions ? permissions.has([PermissionFlagsBits.ReadMessageHistory]) : true;
}

/** Whether the bot can post a reply here. Unknown permissions count as allowed. */
export function canReply(message: AiChatMessage): boolean {
  const me = message.guild?.members.me;
  if (!me || !message.channel.permissionsFor) return true;
  const permissions = message.channel.permissionsFor(me as never);
  if (!permissions) return true;
  return permissions.has([
    message.channel.isThread()
      ? PermissionFlagsBits.SendMessagesInThreads
      : PermissionFlagsBits.SendMessages,
    PermissionFlagsBits.ReadMessageHistory,
  ]);
}

/** Whether the asker can turn AI chat on: `/settings` needs Manage Server. Unknown counts as no. */
function askerCanEnable(message: AiChatMessage): boolean {
  const permissions =
    message.askerPermissions ??
    (message.member && message.channel.permissionsFor
      ? message.channel.permissionsFor(message.member as never)
      : null);
  return permissions ? permissions.has([PermissionFlagsBits.ManageGuild]) : false;
}

/**
 * Tells the asker AI chat is off in this server. A reply to a message cannot be private, so it
 * deletes itself after `aiChat.disabledNotice.deleteAfterMs`.
 */
async function sendDisabledNotice(message: AiChatMessage, logger: AiChatDeps['logger']) {
  const text = askerCanEnable(message) ? replies.disabledStaff : replies.disabled;
  let posted: { delete?: () => Promise<unknown> } | undefined;
  try {
    posted = (await message.reply(replyOptions(text))) as typeof posted;
  } catch (error) {
    logger.error(`AI chat: the reply failed (${error instanceof Error ? error.name : 'error'})`);
    return;
  }
  if (typeof posted?.delete !== 'function') return;
  const remove = posted.delete.bind(posted);
  setTimeout(() => {
    void remove().catch(() => undefined);
  }, aiChat.disabledNotice.deleteAfterMs).unref?.();
}

/** Whether the bot may react here. Unknown permissions count as allowed. */
export function canReact(message: AiChatMessage): boolean {
  const me = message.guild?.members.me;
  if (!me || !message.channel.permissionsFor) return true;
  const permissions = message.channel.permissionsFor(me as never);
  return permissions
    ? permissions.has([PermissionFlagsBits.AddReactions, PermissionFlagsBits.ReadMessageHistory])
    : true;
}

/** Whether the bot may attach embeds here; without it an embed-only reply is rejected. */
export function canEmbed(message: AiChatMessage): boolean {
  const me = message.guild?.members.me;
  if (!me || !message.channel.permissionsFor) return true;
  const permissions = message.channel.permissionsFor(me as never);
  return permissions ? permissions.has([PermissionFlagsBits.EmbedLinks]) : true;
}

/** Whether the bot may attach files here. Unknown permissions count as allowed. */
export function canAttach(message: AiChatMessage): boolean {
  const me = message.guild?.members.me;
  if (!me || !message.channel.permissionsFor) return true;
  const permissions = message.channel.permissionsFor(me as never);
  return permissions ? permissions.has([PermissionFlagsBits.AttachFiles]) : true;
}

/** Whether a message is a prefix command the framework runs ("?gamba 100", not "? why"). */
function isPrefixCommand(content: string, guildId: string, deps: AiChatDeps): boolean {
  const prefix = deps.prefix?.(guildId);
  const text = content.trimStart();
  if (!prefix || !text.startsWith(prefix)) return false;
  const word = /^\S+/.exec(text.slice(prefix.length))?.[0];
  return word !== undefined && (deps.isCommand(word) || deps.isCommand(word.toLowerCase()));
}

/** Whether the message has any attachment at all. */
function hasAttachments(message: AiChatMessage): boolean {
  for (const _ of message.attachments?.values() ?? []) return true;
  return false;
}

/**
 * The question of one message: its @-mention, or the text of a reply to one of the bot's own
 * remembered answers, which continues the conversation and needs no mention. Discord marks any
 * reply to a bot message as a reply to the bot, so only a stored answer counts as a follow-up.
 */
function questionOf(
  message: AiChatMessage,
  botId: string,
  deps: AiChatDeps,
  parentId: string | null,
  at: number,
): string | undefined {
  const mentioned = parseQuestion(message.content, botId);
  if (mentioned !== undefined) return mentioned;
  // A mention with nothing but a file or picture attached asks about that.
  if (isMentioned(message.content, botId) && hasAttachments(message)) {
    return aiChat.defaultAttachmentQuestion;
  }
  if (parentId === null || !message.guildId) return undefined;
  if (!isTurn(deps.db, parentId, { guildId: message.guildId, now: at })) return undefined;
  if (isPrefixCommand(message.content, message.guildId, deps)) return undefined;
  const text = truncateChars(message.content.trim(), aiChat.maxQuestionChars).trimEnd();
  return text === '' ? undefined : text;
}

/** What the checks leave for the answer itself. */
export interface Preflight {
  question: string;
  /** The turn the question continues, or null. */
  parentId: string | null;
  /** What the keyword gates read. */
  gate: string;
  /** When the question was sent. */
  at: number;
  guildId: string;
  /** Tells the server's mod log that a question went unanswered. */
  alert(reason: AiChatFailure): void;
}

/**
 * Everything decided before the model is asked, in order: whether this is a question for the bot,
 * the honeypot, the server's setting, the bot's permissions, the limits and the day's budget. A
 * skip reason when the question is not answered (`notify` posts the one line some of them say).
 */
export async function preflight(
  message: AiChatMessage,
  deps: AiChatDeps,
  options: AnswerOptions,
  notify: (text: string) => Promise<unknown>,
): Promise<SkipReason | Preflight> {
  const { db, runtime, botId, logger } = deps;
  const now = deps.now ?? Date.now;
  if (message.author.bot || message.webhookId || message.system || !message.guildId) {
    return 'ignored';
  }

  // A reply to one of the bot's own answers continues that conversation. A forward or other
  // reference kind names a message that is not the one being answered.
  const reference = message.reference;
  const referenced =
    reference?.messageId &&
    (reference.type ?? MessageReferenceType.Default) === MessageReferenceType.Default
      ? reference.messageId
      : null;
  const at = message.createdTimestamp ?? now();
  const given = options.historyId === undefined ? referenced : options.historyId;
  const question = options.question ?? questionOf(message, botId, deps, given, at);
  if (question === undefined) return 'ignored';
  // A mention that replies to nothing continues the asker's own recent conversation here, so a
  // quick "@bot and what about X?" keeps its context without a reply.
  const parentId =
    given === null && options.historyId === undefined && options.question === undefined
      ? (latestTurn(db, {
          guildId: message.guildId,
          channelId: message.channelId,
          userId: message.author.id,
          now: at,
        }) ?? null)
      : given;
  // What the keyword gates read: the person's words, never an instruction the bot wrote itself.
  const gate = options.question === undefined ? question : (options.gateQuestion ?? '');
  // A given question is not a message that could be a command.
  const word =
    options.question === undefined ? leadingCommandWord(message.content, botId) : undefined;
  // A command word that still reaches here is "@bot help <question>": with AI chat off, the help
  // command answers it itself, so the off notice would be a second reply.
  const commandWord =
    word !== undefined && (deps.isCommand(word) || deps.isCommand(word.toLowerCase()));
  const yields =
    commandWord && (deps.yieldsMention?.(word) || deps.yieldsMention?.(word.toLowerCase()));
  if (commandWord && !yields) {
    // "@bot help me with this code" runs the help command in the framework's eyes but is a question.
    const helpRest =
      options.question === undefined ? mentionHelpRest(message.content, botId) : undefined;
    if (helpRest === undefined || helpClaimsMention(helpRest)) return 'ignored';
  }

  const { guildId } = message;
  /** Tells the server's mod log that a question went unanswered, at most once per reason per window. */
  const alert = (reason: AiChatFailure) => {
    if (!runtime.limits.alert(guildId, reason.kind, now())) return;
    void logMod(guildId, {
      type: 'ai_chat_failed',
      userId: message.author.id,
      channelId: message.channelId,
      reason,
    });
  };
  if (isHoneypotChannel(db, guildId, message.channelId)) return 'honeypot';
  const asker = message.askerRoles ?? message.member;
  if (!aiChatAllowed(db, guildId, message.channelId, message.channel, asker)) {
    // Off for the whole server (the default): say so, or people never learn it exists. A channel
    // left off the allowlist stays quiet, since staff chose that. An edited question replies by
    // editing its answer (`keepOnFailure`), which the notice must never replace. Only a message
    // that starts with the mention is addressed to the bot: "gg @bot" or "?bal @bot" is not.
    if (
      !options.viaInteraction &&
      !options.keepOnFailure &&
      options.question === undefined &&
      !commandWord &&
      startsWithMention(message.content, botId) &&
      !aiChatEnabled(db, guildId) &&
      canReply(message) &&
      runtime.limits.disabled(guildId, message.channelId, message.author.id, now())
    ) {
      await sendDisabledNotice(message, logger);
    }
    return 'not_allowed';
  }
  // Answering costs money, so do not call the model for a reply that cannot be posted.
  if (!options.viaInteraction && !canReply(message)) return 'cannot_reply';
  // A message held back by a limit gets no reply, which would be a reply to spam: one quiet
  // reaction per person per window says it was seen. An interaction says so privately instead.
  const verdict = runtime.limits.check(message.author.id, now());
  if (verdict !== 'ok') {
    if (
      !options.viaInteraction &&
      message.react &&
      canReact(message) &&
      runtime.limits.held(message.author.id, now())
    ) {
      void message.react(aiChat.heldReaction).catch(() => undefined);
    }
    return verdict;
  }
  // Once the day's budget is gone nothing is spent, not even a web search.
  const budget = budgetState(db, now(), runtime.capPico);
  if (budget === 'quiet') return 'quiet';
  if (budget === 'spent') {
    // An answer being replaced is not overwritten by the notice: the caller says it privately.
    if (!options.keepOnFailure && claimBudgetNotice(db, now())) {
      alert({ kind: 'out_of_budget' });
      await notify(replies.outOfBudget);
    }
    return 'budget';
  }
  return { question, parentId, gate, at, guildId, alert };
}
