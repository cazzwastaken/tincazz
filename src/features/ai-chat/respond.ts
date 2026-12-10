import { MessageFlags, PermissionFlagsBits } from 'discord.js';
import type { Db } from '../../db/index.js';
import { isHoneypotChannel } from '../honeypot/index.js';
import { claimBudgetNotice, release, reserve, settle } from './budget.js';
import { aiChat, replies } from './config.js';
import { formatScene } from './context.js';
import { costPico, worstCaseCostPico } from './cost.js';
import { isTurn, loadHistory, recordTurn } from './history.js';
import { leadingCommandWord, parseQuestion, truncateChars } from './mention.js';
import { askModel } from './provider.js';
import { promptBytes } from './request.js';
import type { AiChatRuntime } from './runtime.js';
import { searchWeb, shouldSearch } from './search.js';
import { aiChatAllowed } from './store.js';

/** How every answer is posted: quiet, with no link embeds, even if the original was deleted. */
export interface ReplyOptions {
  content: string;
  allowedMentions: { parse: []; repliedUser: false };
  flags: number;
  failIfNotExists: false;
}

export function replyOptions(content: string): ReplyOptions {
  return {
    content,
    allowedMentions: { parse: [], repliedUser: false },
    flags: MessageFlags.SuppressEmbeds,
    failIfNotExists: false,
  };
}

/** The parts of a message the feature reads. */
export interface AiChatMessage {
  content: string;
  author: { bot: boolean; id: string; username?: string | null; displayName?: string | null };
  webhookId?: string | null;
  system?: boolean;
  /** When the question was sent, so the prompt's clock is the conversation's clock. */
  createdTimestamp?: number | null;
  guildId: string | null;
  channelId: string;
  /** Who the message replies to, so a reply to the bot is a follow-up. */
  mentions?: { repliedUser?: { id: string } | null } | null;
  /** The message this one replies to: the bot's answer, when the conversation continues. */
  reference?: { messageId?: string | null } | null;
  /** The bot's member, to check it can post before any money is spent, and the server's name. */
  guild?: { name?: string | null; members: { me: unknown } } | null;
  channel: {
    name?: string | null;
    isThread(): boolean;
    parentId?: string | null;
    sendTyping?: () => Promise<unknown>;
    permissionsFor?: (member: never) => { has(permissions: bigint[]): boolean } | null;
  };
  reply(options: ReplyOptions): Promise<unknown>;
}

export interface AiChatDeps {
  db: Db;
  runtime: AiChatRuntime;
  /** The bot's user ID. */
  botId: string;
  /** Whether a word is a command name or alias, so "@bot help" stays the command. */
  isCommand(word: string): boolean;
  logger: { warn(message: string): void; error(message: string): void };
  now?: () => number;
}

/** Discord shows a typing indicator for about 10 seconds. */
const typingRefreshMs = 8_000;

/** Whether the bot can post a reply here. Unknown permissions count as allowed. */
function canReply(message: AiChatMessage): boolean {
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

/**
 * The question of one message: its @-mention, or the text of a reply to one of the bot's own
 * answers, which continues the conversation and needs no mention. A reply is recognised by the
 * ping Discord adds, or by the answered message still being remembered when the ping is missing.
 */
function questionOf(
  message: AiChatMessage,
  botId: string,
  db: Db,
  parentId: string | null,
): string | undefined {
  const mentioned = parseQuestion(message.content, botId);
  if (mentioned !== undefined) return mentioned;
  const followUp =
    message.mentions?.repliedUser?.id === botId || (parentId !== null && isTurn(db, parentId));
  if (!followUp) return undefined;
  const text = truncateChars(message.content.trim(), aiChat.maxQuestionChars).trimEnd();
  return text === '' ? undefined : text;
}

/**
 * Search results to put in front of the question, or undefined. Only questions that look like
 * they need it are searched, and a failed search just means no results: the answer still runs.
 */
async function searchContext(
  question: string,
  runtime: AiChatRuntime,
  logger: AiChatDeps['logger'],
): Promise<string | undefined> {
  if (!runtime.searchKey || !shouldSearch(question)) return undefined;
  const result = await searchWeb({
    fetch: runtime.fetch,
    apiKey: runtime.searchKey,
    question,
  });
  if (result.kind === 'error') {
    logger.warn(`AI chat: the web search failed (${result.reason})`);
    return undefined;
  }
  return result.text;
}

/**
 * The whole path of one @-mention: checks, limits, budget reservation, the call, settlement and
 * the reply. Nothing here logs message text, the key or a response body.
 */
export async function answerMention(message: AiChatMessage, deps: AiChatDeps): Promise<void> {
  const { db, runtime, botId, logger } = deps;
  const now = deps.now ?? Date.now;
  if (message.author.bot || message.webhookId || message.system || !message.guildId) return;

  // A reply to one of the bot's own answers continues that conversation.
  const parentId = message.reference?.messageId ?? null;
  const question = questionOf(message, botId, db, parentId);
  if (question === undefined) return;
  const word = leadingCommandWord(message.content, botId);
  if (word !== undefined && (deps.isCommand(word) || deps.isCommand(word.toLowerCase()))) return;

  const { guildId } = message;
  if (isHoneypotChannel(db, guildId, message.channelId)) return;
  if (!aiChatAllowed(db, guildId, message.channelId, message.channel)) return;
  // Answering costs money, so do not call the model for a reply that cannot be posted.
  if (!canReply(message)) return;
  // A message held back by a limit gets no reply: answering it would be a reply to spam.
  if (runtime.limits.check(message.author.id, now()) !== 'ok') return;

  const typing = startTyping(message);
  try {
    // A search is free but slow, so it runs under the typing indicator, before the money is held.
    const search = await searchContext(question, runtime, logger);
    const scene = formatScene({
      guild: message.guild,
      channel: message.channel,
      author: message.author,
      now: message.createdTimestamp ?? now(),
    });
    const history = parentId === null ? [] : loadHistory(db, parentId);
    const prompt = { scene, search, history };

    const held = reserve(
      db,
      now(),
      worstCaseCostPico(promptBytes(question, prompt)),
      runtime.capPico,
    );
    if (!held) {
      // Say it once a day, then stay quiet until the next UTC day.
      if (claimBudgetNotice(db, now())) await send(message, replies.outOfBudget, logger);
      return;
    }

    const result = await askModel({
      fetch: runtime.fetch,
      apiKey: runtime.apiKey,
      model: runtime.model,
      question,
      prompt,
    });

    if (result.kind === 'http') {
      // A refusal from the provider is not billed.
      release(db, held);
      logger.warn(`AI chat: the provider answered HTTP ${result.status}`);
    } else if (result.kind === 'answer' || result.kind === 'empty') {
      // Only reasoning came back: tell the operator, since every answer could fail this way.
      if (result.kind === 'empty') {
        logger.warn(
          `AI chat: the answer was empty (${result.usage?.completionTokens ?? 'unknown'} completion tokens)`,
        );
      }
      // Without a usage block the worst case stays held.
      if (result.usage) settle(db, held, costPico(result.usage));
    } else {
      // A timeout may still have been billed, so its reservation stays.
      logger.warn(`AI chat: the request failed (${result.kind})`);
    }

    const replyId = await send(
      message,
      result.kind === 'answer' ? result.text : replies.failure,
      logger,
    );
    // Only a real answer joins the conversation: the failure reply is not worth remembering.
    if (result.kind === 'answer' && replyId !== undefined) {
      recordTurn(
        db,
        {
          replyId,
          guildId,
          channelId: message.channelId,
          userId: message.author.id,
          parentId,
          question,
          answer: result.text,
        },
        now(),
      );
    }
  } finally {
    clearInterval(typing);
  }
}

function startTyping(message: AiChatMessage) {
  const ping = () => {
    const sent = message.channel.sendTyping?.();
    // A failed indicator never matters.
    if (sent) void sent.catch(() => undefined);
  };
  ping();
  return setInterval(ping, typingRefreshMs);
}

async function send(
  message: AiChatMessage,
  content: string,
  logger: AiChatDeps['logger'],
): Promise<string | undefined> {
  try {
    const posted = (await message.reply(replyOptions(content))) as { id?: string } | undefined;
    return posted?.id;
  } catch (error) {
    // The error name only: it never needs the message.
    logger.error(`AI chat: the reply failed (${error instanceof Error ? error.name : 'error'})`);
  }
}
