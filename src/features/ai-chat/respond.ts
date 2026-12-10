import type { Db } from '../../db/index.js';
import { isHoneypotChannel } from '../honeypot/index.js';
import { claimBudgetNotice, release, reserve, settle } from './budget.js';
import { replies } from './config.js';
import { costPico, worstCaseCostPico } from './cost.js';
import { leadingCommandWord, parseQuestion } from './mention.js';
import { type AskResult, askModel } from './provider.js';
import { promptBytes } from './request.js';
import type { AiChatRuntime } from './runtime.js';
import { aiChatAllowed } from './store.js';

/** The parts of a message the feature reads. */
export interface AiChatMessage {
  content: string;
  author: { bot: boolean; id: string };
  webhookId?: string | null;
  system?: boolean;
  guildId: string | null;
  channelId: string;
  channel: {
    isThread(): boolean;
    parentId?: string | null;
    sendTyping?: () => Promise<unknown>;
  };
  reply(options: {
    content: string;
    allowedMentions: { parse: []; repliedUser: false };
  }): Promise<unknown>;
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

/** Never lets a mention in the model's answer ping anyone. */
const quiet = { parse: [] as [], repliedUser: false as const };

/**
 * The whole path of one @-mention: checks, limits, budget reservation, the call, settlement and
 * the reply. Nothing here logs message text, the key or a response body.
 */
export async function answerMention(message: AiChatMessage, deps: AiChatDeps): Promise<void> {
  const { db, runtime, botId, logger } = deps;
  const now = deps.now ?? Date.now;
  if (message.author.bot || message.webhookId || message.system || !message.guildId) return;

  const question = parseQuestion(message.content, botId);
  if (question === undefined) return;
  const word = leadingCommandWord(message.content, botId);
  if (word !== undefined && (deps.isCommand(word) || deps.isCommand(word.toLowerCase()))) return;

  const { guildId } = message;
  if (isHoneypotChannel(db, guildId, message.channelId)) return;
  if (!aiChatAllowed(db, guildId, message.channelId, message.channel)) return;
  // A message held back by a limit gets no reply: answering it would be a reply to spam.
  if (runtime.limits.check(message.author.id, now()) !== 'ok') return;

  const held = reserve(db, now(), worstCaseCostPico(promptBytes(question)), runtime.capPico);
  if (!held) {
    // Say it once a day, then stay quiet until the next UTC day.
    if (claimBudgetNotice(db, now())) await send(message, replies.outOfBudget, logger);
    return;
  }

  let result: AskResult;
  const typing = startTyping(message);
  try {
    result = await askModel({
      fetch: runtime.fetch,
      apiKey: runtime.apiKey,
      model: runtime.model,
      question,
    });
  } finally {
    clearInterval(typing);
  }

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

  await send(message, result.kind === 'answer' ? result.text : replies.failure, logger);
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

async function send(message: AiChatMessage, content: string, logger: AiChatDeps['logger']) {
  try {
    await message.reply({ content, allowedMentions: quiet });
  } catch (error) {
    // The error name only: it never needs the message.
    logger.error(`AI chat: the reply failed (${error instanceof Error ? error.name : 'error'})`);
  }
}
