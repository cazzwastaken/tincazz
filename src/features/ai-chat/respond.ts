import type { Guild } from 'discord.js';
import type { Db } from '../../db/index.js';
import { isHoneypotChannel } from '../honeypot/index.js';
import { mentionPrefixed } from '../imaging/index.js';
import type { AiChatFailure } from '../logs/index.js';
import { attachmentsBlock, readAttachments } from './attachments.js';
import { budgetState, claimBudgetNotice, release, reserve, settle } from './budget.js';
import { answerButtons } from './buttons.js';
import { wantsChannelContext } from './channel-context.js';
import { aiChat, replies } from './config.js';
import { formatScene } from './context.js';
import { costPico, worstCaseCostPico } from './cost.js';
import { type PlannedReply, planReply } from './format.js';
import { isTurn, loadHistory, recordTurn } from './history.js';
import { messagePictures, unreadableNote } from './images.js';
import { askerCanRead, canAttach, canEmbed, preflight } from './preflight.js';
import { createProgress, editMessageReply, type Progress } from './progress.js';
import {
  fetchQuoted,
  oneLine,
  pagesContext,
  quotedBlock,
  recentMessagesBlock,
  webContext,
} from './prompt-context.js';
import { type AskDiagnostics, type AskResult, askModel } from './provider.js';
import {
  embedReplyOptions,
  fileReplyOptions,
  type ReplyOptions,
  replyOptions,
} from './reply-options.js';
import { type PromptInput, promptBytes } from './request.js';
import {
  parseSearchRequest,
  planSearch,
  searchableText,
  searchWeb,
  wantsVerification,
} from './search.js';
import { type LookupScope, lookupTools, runLookups } from './server-lookups.js';
import {
  type AskerRoles,
  aiChatAllowed,
  aiChatChannelContext,
  aiChatPrompt,
  aiChatServerInfo,
} from './store.js';
import { type AnsweringQuestion, startAnswering } from './taken-back.js';
import type { ToolRound } from './tools.js';
import { inlinePictures } from './vision.js';

export type {
  AiChatDeps,
  AiChatMessage,
  AnswerOptions,
  QuotedMessage,
  SkipReason,
} from './types.js';

import type { AiChatDeps, AiChatMessage, AnswerOptions, SkipReason } from './types.js';

/** Questions being answered right now, so a failure card can show whether load was involved. */
let inflight = 0;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** A failure worth one more try: a rate limit, a server error or a dropped connection. */
function retryable(result: AskResult): boolean {
  if (result.kind === 'http') return result.status === 429 || result.status >= 500;
  return result.kind === 'network' || result.kind === 'invalid';
}

/**
 * Whether AI chat is set up to answer a mention in this channel at all (a key, a server that turned
 * it on and allows the channel, not a honeypot), as opposed to being busy or on cooldown. A command
 * that leaves "@bot help me ..." to AI chat asks this first, so the person is never left without a reply.
 */
export function aiChatTakesMention(
  runtime: unknown,
  db: Db,
  message: {
    guildId: string | null;
    channelId: string;
    channel: Parameters<typeof aiChatAllowed>[3];
    member?: AskerRoles;
  },
): boolean {
  return (
    runtime !== undefined &&
    message.guildId !== null &&
    aiChatAllowed(db, message.guildId, message.channelId, message.channel, message.member) &&
    !isHoneypotChannel(db, message.guildId, message.channelId)
  );
}

/**
 * Whether a prefix command invoked by mentioning the bot (`@bot pet names for a dog?`) leaves the
 * message to AI chat: only when AI chat will take it, so nobody is left without a reply. The
 * image commands ask this; their names and aliases are common words that start questions.
 */
export function mentionLeftToAiChat(
  runtime: unknown,
  db: Db,
  message: Parameters<typeof aiChatTakesMention>[2],
  prefix: unknown,
): boolean {
  return mentionPrefixed(prefix) && aiChatTakesMention(runtime, db, message);
}

/** A provider refusal (not a rate limit) of a request that carried pictures: probably the pictures. */
function rejectedPictures(result: AskResult, sent: PromptInput): boolean {
  return (
    result.kind === 'http' &&
    result.status >= 400 &&
    result.status < 500 &&
    result.status !== 429 &&
    (sent.images?.length ?? 0) > 0
  );
}

/** A refusal of the request itself while it offered lookups: probably the functions. */
function rejectedLookups(result: AskResult, sent: PromptInput): boolean {
  return (
    result.kind === 'http' &&
    (result.status === 400 || result.status === 404 || result.status === 422) &&
    sent.tools !== undefined
  );
}

/** The line telling the model how many attached pictures it was not given. */
const droppedPicturesNote = (count: number) => `[pictures you cannot see: ${count} attached]`;

/** The failure kinds of the mod log. Only called for a result that is not an answer. */
function failureOf(result: AskResult): AiChatFailure {
  return result.kind === 'http'
    ? { kind: 'http', status: result.status }
    : { kind: result.kind === 'answer' || result.kind === 'tools' ? 'invalid' : result.kind };
}

/** What the channel sees when there is no answer: the honest reason, never provider details. */
function failureReply(result: AskResult): string {
  if (result.kind === 'empty') return result.truncated ? replies.outOfRoom : replies.noAnswer;
  if (result.kind === 'timeout') return replies.timeout;
  return replies.failure;
}

/** One log line of a failed attempt: kinds and numbers only, never text or a body. */
function describeFailure(result: AskResult, diag: AskDiagnostics): string {
  const parts = [result.kind === 'http' ? `HTTP ${result.status}` : result.kind];
  if (diag.code) parts.push(`code ${diag.code}`);
  if (diag.elapsedMs !== undefined) parts.push(`${diag.elapsedMs} ms`);
  if (diag.finishReason) parts.push(`finish ${diag.finishReason}`);
  if (result.kind === 'empty' && result.usage)
    parts.push(`${result.usage.completionTokens} completion tokens`);
  if (diag.requestId) parts.push(`request ${diag.requestId}`);
  parts.push(`${inflight} in flight`);
  return parts.join(', ');
}

/** Discord shows a typing indicator for about 10 seconds. */
const typingRefreshMs = 8_000;

/** An embed answer as one plain message: the title in bold, the text cut at the message limit. */
function plainFallback(title: string | undefined, body: string): string {
  const text = title ? `**${title}**\n${body}` : body;
  const chars = Array.from(text);
  return chars.length <= aiChat.maxReplyChars
    ? text
    : `${chars.slice(0, aiChat.maxReplyChars - 1).join('')}…`;
}

/** What became of one question: a reply was posted, or it was skipped for a reason. */
export type AnswerOutcome = { status: 'answered' } | { status: 'skipped'; reason: SkipReason };

/**
 * The whole path of one question: checks, limits, budget reservation, the call, settlement and
 * the reply. Nothing here logs message text, the key or a response body. The outcome says whether
 * anything was posted, so a caller with an interaction to answer can say why not.
 */
export async function answerMention(
  message: AiChatMessage,
  deps: AiChatDeps,
  options: AnswerOptions = {},
): Promise<AnswerOutcome> {
  const state = { replied: false };
  const skipped = await handleMention(message, deps, options, state);
  return state.replied || skipped === undefined
    ? { status: 'answered' }
    : { status: 'skipped', reason: skipped };
}

async function handleMention(
  message: AiChatMessage,
  deps: AiChatDeps,
  options: AnswerOptions,
  state: { replied: boolean },
): Promise<SkipReason | undefined> {
  const { db, runtime, botId, logger } = deps;
  const now = deps.now ?? Date.now;
  const checked = await preflight(message, deps, options, (text) =>
    send(message, text, logger, undefined, state),
  );
  if (typeof checked === 'string') return checked;
  const { question, parentId, gate, at, guildId, alert } = checked;

  const typing = startTyping(message);
  // Streaming shows the answer as it is written, except where a failure must not replace an
  // answer (the buttons, an edited question): those still post only the finished answer.
  const progress: Progress | undefined =
    runtime.stream === true && runtime.streamOff !== true && !options.keepOnFailure
      ? createProgress({
          post: async (opening) => {
            const posted = await message.reply(opening);
            state.replied = true;
            return posted;
          },
          // An interaction reply is edited by replying again; a message reply by a message edit.
          edit: (posted, next) =>
            options.viaInteraction ? message.reply(next) : editMessageReply(posted, next),
          ...(deps.now ? { now: deps.now } : {}),
        })
      : undefined;
  // A member's question deleted while it is answered: its answer goes as soon as it is posted.
  const tracked: AnsweringQuestion | undefined =
    !options.viaInteraction && message.id ? startAnswering(message.id) : undefined;
  inflight++;
  try {
    const remembered = parentId !== null && isTurn(db, parentId, { guildId, now: at });
    const history = remembered ? loadHistory(db, parentId, undefined, { guildId, now: at }) : [];
    // A reply to someone else's message (or an old answer) with a mention carries that message along.
    const quotedMessage =
      parentId !== null && !remembered
        ? await fetchQuoted(message, options.quotedMaxChars)
        : undefined;
    // Pictures go to the model as pictures; text and code files are read here, after the budget
    // check, so a day that is out of budget downloads nothing.
    const ownAttachments = [...(message.attachments?.values() ?? [])];
    // Pictures are downloaded and sent inline, so the provider never has to fetch from Discord.
    const wanted = [...new Set([...messagePictures(message), ...(quotedMessage?.images ?? [])])];
    const pictures = await inlinePictures(
      wanted.slice(0, aiChat.vision.maxImages),
      runtime.fileFetch ?? runtime.fetch,
    );
    if (pictures.failed > 0) logger.warn(`AI chat: ${pictures.failed} picture(s) not loaded`);
    let images = pictures.loaded.map((picture) => picture.dataUrl);
    /** The Discord URLs of the pictures the model is shown, so the rest can be named. */
    const shown = pictures.loaded.map((picture) => picture.source);
    const fetched = await readAttachments(
      [...ownAttachments, ...(quotedMessage?.attachments ?? [])],
      runtime.fileFetch ?? runtime.fetch,
    );
    if (fetched.skipped.length > 0)
      logger.warn(`AI chat: ${fetched.skipped.length} attachment(s) not read`);
    const readNames = fetched.read.map((file) => file.name);
    const filesBlock = fetched.read.length > 0 ? attachmentsBlock(fetched.read) : undefined;
    const quotedNote = unreadableNote(quotedMessage?.attachments ?? [], shown, readNames);
    const quoted =
      quotedMessage === undefined
        ? undefined
        : quotedBlock({
            ...quotedMessage,
            text: [quotedMessage.text, quotedNote].filter(Boolean).join('\n'),
          });
    // Only a question about the conversation, in a server that opted in, reads the channel.
    const channelBlock =
      aiChatChannelContext(db, guildId) && wantsChannelContext(gate) && askerCanRead(message)
        ? await recentMessagesBlock(message, botId)
        : undefined;
    // A search is free but slow, so it runs under the typing indicator, before the money is held.
    const basePlan = planSearch(gate);
    // "Fact check this": look up what the replied-to message says, unless it is code or long,
    // which must not reach public search engines (the same rule as `planSearch`).
    const plan =
      basePlan.query === undefined &&
      quotedMessage !== undefined &&
      wantsVerification(gate) &&
      searchableText(quotedMessage.text)
        ? { ...basePlan, query: oneLine(quotedMessage.text, aiChat.search.maxQueryChars) }
        : basePlan;
    const search = await webContext(
      { query: plan.query, links: quotedMessage ? `${gate}\n${quotedMessage.text}` : gate },
      runtime,
      logger,
    );
    const serverPrompt = aiChatPrompt(db, guildId);
    // Pictures of the question and of the message it replies to.
    /** Pictures the provider refused, so the model is told it was not shown them. */
    let dropped = 0;
    const ownNote = unreadableNote(ownAttachments, shown, readNames);
    const scene = formatScene({
      guild: { id: guildId, name: message.guild?.name },
      channel: message.channel,
      author: {
        ...message.author,
        displayName: message.member?.displayName ?? message.author.displayName,
      },
      now: message.createdTimestamp ?? now(),
    });
    // Only a person's own question looks the server up, and only where staff turned that on.
    const lookups: LookupScope | undefined =
      message.guild &&
      gate !== '' &&
      !options.noLookups &&
      runtime.lookupsOff !== true &&
      aiChatServerInfo(db, guildId)
        ? {
            db,
            // The real server behind the few fields the rest of the path reads.
            guild: message.guild as unknown as Guild,
            channelId:
              message.channel.isThread() && message.channel.parentId
                ? message.channel.parentId
                : message.channelId,
            askerId: message.author.id,
            now: at,
          }
        : undefined;
    const lookupsUntil = now() + aiChat.lookups.deadlineMs;
    /** What was looked up for this question so far; a later call keeps it. */
    const toolRounds: ToolRound[] = [];
    /** The provider refused the functions: this question goes on without them. */
    let lookupsRefused = false;
    /**
     * One question's model call: reserved, settled, and retried once when that is likely to help.
     * Undefined when the budget cannot cover the first call (the notice is sent here); otherwise
     * the last thing the provider returned. A failure is alerted once, after the last attempt,
     * with what an operator needs to diagnose it.
     */
    const ask = async (given: PromptInput): Promise<AskResult | undefined> => {
      const buildPrompt = (): PromptInput => {
        const note = [ownNote, dropped > 0 ? droppedPicturesNote(dropped) : undefined]
          .filter(Boolean)
          .join('\n');
        return {
          ...given,
          ...(serverPrompt ? { serverPrompt } : {}),
          ...(deps.commandSummary ? { commands: deps.commandSummary } : {}),
          ...(images.length > 0 ? { images } : {}),
          ...(filesBlock ? { files: filesBlock } : {}),
          ...(note ? { note } : {}),
          ...(lookups && !lookupsRefused
            ? {
                tools: lookupTools,
                toolRounds,
                toolsDone: toolRounds.length >= aiChat.lookups.maxRounds || now() >= lookupsUntil,
              }
            : {}),
          ...(lookupsRefused ? { lookupsFailed: true } : {}),
        };
      };
      const prompt = buildPrompt();
      let result: AskResult | undefined;
      let diag: AskDiagnostics = {};
      let attempts = 0;
      let sent = prompt;
      let maxAttempts: number = aiChat.maxAttempts;
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        const held = reserve(
          db,
          now(),
          worstCaseCostPico(promptBytes(question, sent)),
          runtime.capPico,
        );
        if (!held) {
          if (result !== undefined) break;
          // Text streamed before a lookup is already posted: it must not stay there half-written.
          const shown = await progress?.finish(replyOptions(replies.outOfBudget));
          if (shown?.posted) {
            if (claimBudgetNotice(db, now())) alert({ kind: 'out_of_budget' });
            if (tracked?.gone && shown.id !== undefined) {
              await message.channel.messages?.delete?.(shown.id).catch(() => undefined);
            }
            return undefined;
          }
          // Say it once a day, then stay quiet until the next UTC day.
          if (!options.keepOnFailure && claimBudgetNotice(db, now())) {
            alert({ kind: 'out_of_budget' });
            await send(message, replies.outOfBudget, logger, undefined, state);
          }
          return undefined;
        }
        attempts = attempt;
        diag = {};
        const streaming = progress !== undefined && runtime.streamOff !== true;
        result = await askModel({
          fetch: runtime.fetch,
          apiKey: runtime.apiKey,
          model: runtime.model,
          question,
          prompt: sent,
          diag,
          ...(streaming ? { stream: true, onText: (text: string) => progress?.show(text) } : {}),
        });
        if (streaming && (diag.streamRefused || diag.streamWithoutUsage)) {
          // Without a usage report every streamed answer would hold its worst case all day.
          runtime.streamOff = true;
          logger.warn(
            `AI chat: streaming turned off (${diag.streamRefused ? 'refused' : 'no usage reported'})`,
          );
        }

        if (result.kind === 'http' || result.kind === 'network') {
          // A refusal, or no connection at all, is not billed: an outage must not drain the day.
          release(db, held);
        } else if ('usage' in result) {
          // Without a usage block the worst case stays held.
          if (result.usage) settle(db, held, costPico(result.usage));
        }
        // A timeout may still have been billed, so its reservation stays.

        if (result.kind === 'answer' || result.kind === 'tools') {
          if (lookupsRefused && toolRounds.length === 0 && runtime.lookupsOff !== true) {
            // The same request went through without the functions, so they were the problem. After
            // a round that worked it was something else (its size, say): only this question suffers.
            runtime.lookupsOff = true;
            logger.warn('AI chat: server lookups turned off (refused)');
          }
          return result;
        }
        logger.warn(`AI chat: attempt ${attempt} failed (${describeFailure(result, diag)})`);
        const picturesRejected = rejectedPictures(result, sent) && attempt < maxAttempts;
        if (!picturesRejected && rejectedLookups(result, sent)) {
          // Not one of the usual attempts: dropping the pictures may have used those up.
          maxAttempts = attempt + 1;
          lookupsRefused = true;
          sent = buildPrompt();
          continue;
        }
        if (attempt === maxAttempts) break;
        if (picturesRejected) {
          // The model cannot take pictures: ask again with a note instead, and do not send them again.
          dropped = images.length;
          images = [];
          sent = buildPrompt();
        } else if (result.kind === 'empty') {
          // All reasoning and no text: ask again for a direct answer, or an honest "I don't know".
          sent = { ...buildPrompt(), concise: true };
        } else if (retryable(result)) {
          await sleep(runtime.retryDelayMs ?? aiChat.retryDelayMs);
        } else {
          break;
        }
      }
      if (result === undefined) return undefined;
      const usage = result.kind === 'empty' ? result.usage : undefined;
      alert({
        ...failureOf(result),
        detail: {
          attempts,
          inflight,
          model: runtime.model,
          searched: prompt.search !== undefined,
          ...diag,
          ...(usage
            ? { promptTokens: usage.promptTokens, completionTokens: usage.completionTokens }
            : {}),
        },
      });
      return result;
    };

    /** `ask`, with every lookup the model asks for run in between. The last round must answer. */
    const askWithLookups = async (given: PromptInput) => {
      for (;;) {
        const reply = await ask(given);
        if (reply?.kind !== 'tools' || !lookups) return reply;
        toolRounds.push(await runLookups(lookups, reply.calls, logger));
      }
    };

    // When the keyword gate found nothing to search, the model may still ask for a search itself
    // (`SEARCH: <query>`) because it does not know. That is one more call, so it is offered only
    // while a search backend exists and this turn has no results yet.
    const offerSearch = runtime.searxngUrl !== undefined && search === undefined;
    let result = await askWithLookups({
      scene,
      search,
      history,
      offerSearch,
      searchRequested: plan.requested === true && search === undefined,
      quoted,
      channel: channelBlock,
    });
    if (result === undefined) return 'budget';

    const query =
      result.kind === 'answer' && offerSearch ? parseSearchRequest(result.text) : undefined;
    if (query !== undefined && runtime.searxngUrl) {
      // The first call is paid for. Only look anything up while the day still has budget.
      const found =
        budgetState(db, now(), runtime.capPico) === 'open'
          ? await searchWeb({
              fetch: runtime.fetch,
              searxngUrl: runtime.searxngUrl,
              question: query,
            })
          : undefined;
      if (found?.kind === 'ok') {
        // Pages from the results too; the question's own links were already tried.
        const pages = await pagesContext(
          [],
          found.items.map((item) => item.url),
          runtime,
          logger,
        );
        const context = pages === undefined ? found.text : `${found.text}\n\n${pages}`;
        result = await askWithLookups({
          scene,
          search: context,
          history,
          quoted,
          channel: channelBlock,
        });
        if (result === undefined) return 'budget';
      } else {
        if (found) logger.warn(`AI chat: the web search failed (${found.reason})`);
        // Nothing found is no reason to give up: answer from what the model knows, with the doubt
        // stated, so "estimate it" still gets an estimate.
        result = await askWithLookups({
          scene,
          history,
          quoted,
          channel: channelBlock,
          searchFailed: true,
        });
        if (result === undefined) return 'budget';
      }
    }
    // A `SEARCH:` line is a request, never an answer: it must not reach the channel or memory.
    if (result.kind === 'answer' && parseSearchRequest(result.text) !== undefined) {
      result = { kind: 'answer', text: replies.notFound, usage: undefined };
    }

    const storedQuestion = quotedMessage
      ? `[replying to ${quotedMessage.name}: "${oneLine(quotedMessage.text, aiChat.quoted.memoryChars)}"] ${question}`
      : question;
    const answer = result.kind === 'answer' ? result.text : undefined;
    const planned = answer === undefined ? undefined : planReply(answer);
    // An answer being replaced is not overwritten by a failure line: it says nothing and stays.
    if (planned === undefined && options.keepOnFailure) return 'failed';
    const reply = {
      ...(planned ? replyFor(message, planned) : replyOptions(failureReply(result))),
      components: answerButtons,
    };
    // A streamed answer may already have its reply: the finished answer replaces what was shown.
    // Otherwise (nothing streamed, or nothing worth showing yet) it is posted now.
    const streamed = progress ? await progress.finish(reply) : { posted: false as const };
    if (streamed.posted && streamed.id === undefined) alert({ kind: 'reply_failed' });
    const replyId = streamed.posted
      ? streamed.id
      : await send(message, reply, logger, () => alert({ kind: 'reply_failed' }), state);
    if (replyId !== undefined && tracked?.gone) {
      // The question was deleted while it was answered: the answer goes too, and is not remembered.
      await message.channel.messages?.delete?.(replyId).catch(() => undefined);
      return 'failed';
    }
    // Every reply the bot posts joins the conversation, failures included, so replying to one
    // ("try again", "estimate it") continues it instead of being ignored.
    if (replyId !== undefined) {
      recordTurn(
        db,
        {
          replyId,
          guildId,
          channelId: message.channelId,
          userId: message.author.id,
          parentId: options.store ? options.store.parentId : remembered ? parentId : null,
          question: options.store?.question ?? storedQuestion,
          // A member's message, so deleting or editing it reaches this answer; not an interaction.
          questionId: options.viaInteraction ? null : (message.id ?? null),
          answer: storedAnswer(planned?.body ?? failureReply(result)),
        },
        now(),
      );
      return undefined;
    }
    // The reply could not be posted (the failure is logged and alerted): nothing reached the channel.
    return 'failed';
  } finally {
    tracked?.done();
    inflight--;
    clearInterval(typing);
  }
}

/** What memory keeps of an answer: an attached one is long, and a follow-up needs only its start. */
function storedAnswer(body: string): string {
  const chars = Array.from(body);
  return chars.length <= aiChat.maxAnswerChars
    ? body
    : `${chars.slice(0, aiChat.maxAnswerChars - 1).join('')}…`;
}

/** How a planned answer is posted, with a plainer form where the bot lacks a permission. */
function replyFor(message: AiChatMessage, planned: PlannedReply): ReplyOptions {
  if (planned.file) {
    if (canAttach(message)) return fileReplyOptions(planned.body);
    // No Attach Files: as much as an embed holds, or as much as a message holds without Embed Links.
    const cut = `${Array.from(planned.body)
      .slice(0, aiChat.maxAnswerChars - 1)
      .join('')}…`;
    return canEmbed(message)
      ? embedReplyOptions(cut, planned.title)
      : replyOptions(plainFallback(planned.title, cut));
  }
  if (!planned.embed) return replyOptions(planned.body);
  return canEmbed(message)
    ? embedReplyOptions(planned.body, planned.title)
    : replyOptions(plainFallback(planned.title, planned.body));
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
  options: ReplyOptions | string,
  logger: AiChatDeps['logger'],
  onFail?: () => void,
  state?: { replied: boolean },
): Promise<string | undefined> {
  try {
    const posted = (await message.reply(
      typeof options === 'string' ? replyOptions(options) : options,
    )) as { id?: string } | undefined;
    if (state) state.replied = true;
    return posted?.id;
  } catch (error) {
    // The error name only: it never needs the message.
    onFail?.();
    logger.error(`AI chat: the reply failed (${error instanceof Error ? error.name : 'error'})`);
  }
}
