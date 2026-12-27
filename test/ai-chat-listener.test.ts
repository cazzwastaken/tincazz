import { container } from '@sapphire/framework';
import { Events, MessageFlags, PermissionFlagsBits } from 'discord.js';
import { eq } from 'drizzle-orm';
import sharp from 'sharp';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import { aiChatTurns } from '../src/db/schema.js';
import {
  type AiChatRuntime,
  addAiChatChannel,
  aiChat,
  answerButtons,
  answerMention,
  buildCommandSummary,
  claimBudgetNotice,
  costPico,
  createLimits,
  embedReplyOptions,
  type fileReplyOptions,
  formatRecentMessages,
  formatScene,
  promptBytes,
  replies,
  replyOptions,
  reserve,
  setAiChatBypassRole,
  setAiChatChannelContext,
  setAiChatEnabled,
  setAiChatPrompt,
  settle,
  spentToday,
  systemPrompt,
  worstCaseCostPico,
} from '../src/features/ai-chat/index.js';
import { setHoneypot } from '../src/features/honeypot/index.js';
import { logMod } from '../src/features/logs/send.js';
import { setStoredPrefix } from '../src/features/settings/prefix.js';
import { testDatabase } from './support/db.js';
import { testEnv } from './support/env.js';

vi.mock('../src/features/logs/send.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/features/logs/send.js')>()),
  logMod: vi.fn(async () => true),
}));

const BOT = '123456789012345678';
/** Every posted answer carries the Regenerate and Shorter buttons. */
const answered = (options: object) => ({ ...options, components: answerButtons });
/** A fixed send time, so the scene block (and the reservation) is the same in every test. */
const CREATED = 1_700_000_000_000;
const KEY = 'sk-super-secret-key';
let client: ReturnType<typeof createClient>;

/** The message create and delete listener runs still going, so a test waits for them, not a clock. */
const running = new Map<string | symbol, Set<Promise<unknown>>>([
  [Events.MessageCreate, new Set()],
  [Events.MessageDelete, new Set()],
]);

beforeAll(async () => {
  client = createClient(testEnv);
  await client.stores.load();
  for (const listener of client.stores.get('listeners').values()) {
    const runs = listener.event === undefined ? undefined : running.get(listener.event);
    if (!runs) continue;
    const run = listener.run.bind(listener);
    listener.run = (...args: unknown[]) => {
      const done = Promise.resolve(run(...args));
      const forget = () => runs.delete(done);
      runs.add(done);
      done.then(forget, forget);
      return done;
    };
  }
});

/** Waits until every run of the event's listeners (including any started meanwhile) is over. */
async function listenersDone(event: string = Events.MessageCreate) {
  const runs = running.get(event) ?? new Set();
  while (runs.size > 0) await Promise.allSettled([...runs]);
}

const completion = (
  content: string,
  usage: unknown = { prompt_tokens: 100, completion_tokens: 20 },
) =>
  new Response(JSON.stringify({ choices: [{ message: { content } }], usage }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });

let fetchMock: ReturnType<typeof vi.fn>;
let logger: {
  warn: ReturnType<typeof vi.fn>;
  error: ReturnType<typeof vi.fn>;
  info: ReturnType<typeof vi.fn>;
};

function setRuntime(overrides: Partial<AiChatRuntime> = {}) {
  container.aiChat = {
    apiKey: KEY,
    model: 'test-model',
    capPico: 1e12,
    fetch: fetchMock as unknown as typeof fetch,
    limits: createLimits(10_000, 20),
    retryDelayMs: 0,
    // Attachments are downloaded through this: nothing in a test reaches the network.
    fileFetch: (async () => new Response('', { status: 404 })) as unknown as typeof fetch,
    // No test opens a real connection: pages fail unless a test sets its own transport.
    pageTransport: async () => {
      throw new TypeError('no network in tests');
    },
    ...overrides,
  };
}

beforeEach(() => {
  container.db = testDatabase();
  vi.mocked(logMod).mockClear();
  logger = { warn: vi.fn(), error: vi.fn(), info: vi.fn() };
  container.logger = logger as never;
  fetchMock = vi.fn(async () => completion('A pointer is a variable that holds a memory address.'));
  setRuntime();
  setAiChatEnabled(container.db, '2', true, 1);
});

afterEach(() => {
  container.aiChat = undefined;
  vi.useRealTimers();
});

function makeMessage(content: string, overrides: Record<string, unknown> = {}) {
  return {
    content,
    author: { bot: false, id: '1' },
    webhookId: null,
    system: false,
    guildId: '2',
    channelId: '3',
    client: { user: { id: BOT } },
    createdTimestamp: CREATED,
    channel: { id: '3', isThread: () => false, sendTyping: vi.fn(async () => undefined) },
    reply: vi.fn(async (_options: unknown) => ({})),
    react: vi.fn(async (_emoji: string) => ({})),
    ...overrides,
  };
}

async function emit(message: ReturnType<typeof makeMessage>) {
  client.emit(Events.MessageCreate, message as never);
  await listenersDone();
}

const ask = `<@${BOT}> what's a pointer?`;

/**
 * For a wait on runs that are held open (so `listenersDone` would never return): it polls until
 * the condition holds, with room for a loaded machine.
 */
const held = { timeout: 10_000, interval: 5 };

const textsOf = (messages: ReturnType<typeof makeMessage>[]) =>
  messages.flatMap((m) => m.reply.mock.calls.map((c) => (c[0] as { content: string }).content));

/** What the feature reserves for the ask from `userId`: the whole prompt it would send. */
const reservedFor = (userId: string) =>
  worstCaseCostPico(
    promptBytes("what's a pointer?", {
      // The listener adds the bot's own commands to every prompt.
      commands: buildCommandSummary(
        [...client.stores.get('commands').values()].filter(
          (command) => typeof command.chatInputRun === 'function',
        ),
      ),
      scene: formatScene({
        guild: { id: '2' },
        channel: { isThread: () => false },
        author: { id: userId },
        now: CREATED,
      }),
    }),
  );

/** The JSON body of the first provider call. */
function sentBody() {
  const init = fetchMock.mock.calls[0]?.[1] as RequestInit | undefined;
  return JSON.parse(String(init?.body));
}

/** Runs the feature directly, so the mocked log route is the one it calls. */
const direct = (message: ReturnType<typeof makeMessage>) =>
  answerMention(message as never, {
    db: container.db,
    runtime: container.aiChat as AiChatRuntime,
    botId: BOT,
    isCommand: () => false,
    logger: logger as never,
    now: () => CREATED,
  });

describe('"@bot help ..." mentions', () => {
  const withHelp = (message: ReturnType<typeof makeMessage>) =>
    answerMention(message as never, {
      db: container.db,
      runtime: container.aiChat as AiChatRuntime,
      botId: BOT,
      isCommand: (word) => word === 'help',
      logger: logger as never,
      now: () => CREATED,
    });

  it('answers "help me with this code" as a question', async () => {
    const outcome = await withHelp(makeMessage(`<@${BOT}> help me with this code`));
    expect(outcome.status).toBe('answered');
  });

  it('leaves a bare "help" and "help <topic>" to the command', async () => {
    for (const text of ['help', 'help coins']) {
      const outcome = await withHelp(makeMessage(`<@${BOT}> ${text}`));
      expect(outcome, text).toEqual({ status: 'skipped', reason: 'ignored' });
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('AI chat listener', () => {
  it('answers a direct mention as a quiet reply with a typing indicator', async () => {
    const message = makeMessage(ask);
    await emit(message);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = sentBody();
    expect(body.messages.at(-1)).toEqual({ role: 'user', content: "what's a pointer?" });
    expect(body.model).toBe('test-model');
    expect(message.reply).toHaveBeenCalledWith({
      content: 'A pointer is a variable that holds a memory address.',
      allowedMentions: { parse: [], repliedUser: false },
      flags: MessageFlags.SuppressEmbeds,
      failIfNotExists: false,
      components: answerButtons,
    });
    expect(message.channel.sendTyping).toHaveBeenCalled();
  });

  it('bills the usage the response reports, reasoning included', async () => {
    fetchMock.mockResolvedValueOnce(
      completion('ok', {
        prompt_tokens: 1000,
        completion_tokens: 150,
        prompt_tokens_details: { cached_tokens: 400 },
      }),
    );
    await emit(makeMessage(ask));
    const expected = costPico({ promptTokens: 1000, completionTokens: 150, cachedTokens: 400 });
    expect(spentToday(container.db, Date.now())).toBe(expected);
  });

  it('does nothing when the feature has no API key', async () => {
    container.aiChat = undefined;
    const message = makeMessage(ask);
    await emit(message);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(message.reply).not.toHaveBeenCalled();
  });

  it('tells the asker AI chat is off in a server that has not turned it on', async () => {
    const message = makeMessage(ask, { guildId: '77' });
    await emit(message);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(message.reply).toHaveBeenCalledTimes(1);
    expect(message.reply).toHaveBeenCalledWith(replyOptions(replies.disabled));
  });

  it('only answers in the listed channels, and counts a thread as its parent', async () => {
    addAiChatChannel(container.db, '2', 'allowed', 1);
    const elsewhere = makeMessage(ask);
    await emit(elsewhere);
    expect(elsewhere.reply).not.toHaveBeenCalled();

    const inChannel = makeMessage(ask, { channelId: 'allowed', author: { bot: false, id: '5' } });
    await emit(inChannel);
    expect(inChannel.reply).toHaveBeenCalledTimes(1);

    const inThread = makeMessage(ask, {
      channelId: 'thread',
      author: { bot: false, id: '6' },
      channel: {
        isThread: () => true,
        parentId: 'allowed',
        sendTyping: vi.fn(async () => undefined),
      },
    });
    await emit(inThread);
    expect(inThread.reply).toHaveBeenCalledTimes(1);
  });

  it('answers a member with the bypass role outside the listed channels', async () => {
    addAiChatChannel(container.db, '2', 'allowed', 1);
    setAiChatBypassRole(container.db, '2', 'ai-guy', 1);
    const member = (roles: string[]) => ({ displayName: 'Nick', roles: { cache: new Set(roles) } });
    const without = makeMessage(ask, { member: member(['other']) });
    await emit(without);
    expect(without.reply).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();

    const holder = makeMessage(ask, {
      author: { bot: false, id: '5' },
      member: member(['ai-guy']),
    });
    await emit(holder);
    expect(holder.reply).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('ignores bots, webhooks, DMs, other mentions and empty questions', async () => {
    const ignored = [
      makeMessage(ask, { author: { bot: true, id: '1' } }),
      makeMessage(ask, { webhookId: '9' }),
      makeMessage(ask, { guildId: null }),
      makeMessage('@everyone what is a pointer?'),
      makeMessage('@here hello'),
      makeMessage(`<@&${BOT}> what is a pointer?`),
      makeMessage('<@999999999999999999> what is a pointer?'),
      makeMessage(`<@${BOT}>`),
      makeMessage(`<@${BOT}>   `),
      makeMessage('what is a pointer?'),
    ];
    for (const message of ignored) await emit(message);
    expect(fetchMock).not.toHaveBeenCalled();
    for (const message of ignored) expect(message.reply).not.toHaveBeenCalled();
  });

  it('answers "@bot explain ..." as a question: /explain is slash-only, so it never claims the mention', async () => {
    const message = makeMessage(`<@${BOT}> explain this code: mov eax, 1`);
    await emit(message);
    expect(message.reply).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const names = [...client.stores.get('commands').keys()];
    // `/explain` exists, but it has no prefix form, so it never claims the mention.
    expect(names).toContain('explain');
  });

  it('lists /explain to the model like any slash command', async () => {
    await emit(makeMessage(ask));
    expect(sentBody().messages[0].content).toContain('/explain: ');
  });

  it('leaves "@bot <command>" to the command framework', async () => {
    const message = makeMessage(`<@${BOT}> ping`);
    await emit(message);
    expect(fetchMock).not.toHaveBeenCalled();
    const help = makeMessage(`<@${BOT}> Help`, { author: { bot: false, id: '8' } });
    await emit(help);
    expect(fetchMock).not.toHaveBeenCalled();
    // A sentence that merely starts with "help" is a question, not the help command.
    const sentence = makeMessage(`<@${BOT}> Help me please`, { author: { bot: false, id: '9' } });
    await emit(sentence);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('ignores a reply to a bot message that is not a remembered answer', async () => {
    // Discord reports the replied-to author whether or not the reply pinged: a gamba card, a help
    // card or a failure reply is not a conversation.
    const message = makeMessage('nice win', {
      mentions: { repliedUser: { id: BOT } },
      reference: { messageId: 'gamba-card' },
    });
    await emit(message);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(message.reply).not.toHaveBeenCalled();
  });

  it('does not answer a prefix command sent as a reply to an answer', async () => {
    setRuntime({ limits: createLimits(0, 20) });
    await emit(makeMessage(ask, { reply: vi.fn(async () => ({ id: 'r1' })) }));
    fetchMock.mockClear();
    const command = makeMessage(`${testEnv.COMMAND_PREFIX}gamba 100`, {
      reference: { messageId: 'r1' },
    });
    await emit(command);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('leaves an image prefix command sent as a reply to an answer to the command', async () => {
    setRuntime({ limits: createLimits(0, 20) });
    await emit(makeMessage(ask, { reply: vi.fn(async () => ({ id: 'r1' })) }));
    fetchMock.mockClear();
    for (const word of ['pet', 'quote', 'reverse']) {
      await emit(
        makeMessage(`${testEnv.COMMAND_PREFIX}${word}`, { reference: { messageId: 'r1' } }),
      );
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('answers "@bot <image command> ..." as a question: image commands leave mentions to AI chat', async () => {
    const message = makeMessage(`<@${BOT}> pet names for a dog?`);
    await emit(message);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(message.reply).toHaveBeenCalledTimes(1);
  });

  it('ignores a forward or any reference that is not a plain reply', async () => {
    setRuntime({ limits: createLimits(0, 20) });
    await emit(makeMessage(ask, { reply: vi.fn(async () => ({ id: 'r1' })) }));
    fetchMock.mockClear();
    await emit(makeMessage('and?', { reference: { messageId: 'r1', type: 1 } }));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not continue a conversation from another server', async () => {
    setRuntime({ limits: createLimits(0, 20) });
    setAiChatEnabled(container.db, '9', true, 1);
    await emit(makeMessage(ask, { guildId: '9', reply: vi.fn(async () => ({ id: 'r1' })) }));
    fetchMock.mockClear();
    await emit(makeMessage('and?', { reference: { messageId: 'r1' } }));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('ignores a follow-up to an answer past its time to live', async () => {
    const deps = (at: number) => ({
      db: container.db,
      runtime: container.aiChat as AiChatRuntime,
      botId: BOT,
      isCommand: () => false,
      logger: logger as never,
      now: () => at,
    });
    setRuntime({ limits: createLimits(0, 20) });
    const first = makeMessage(ask, { reply: vi.fn(async () => ({ id: 'r1' })) });
    await answerMention(first as never, deps(CREATED));
    fetchMock.mockClear();
    const late = makeMessage('and?', {
      createdTimestamp: CREATED + aiChat.memory.ttlMs + 1,
      reference: { messageId: 'r1' },
    });
    await answerMention(late as never, deps(CREATED + aiChat.memory.ttlMs + 1));
    expect(fetchMock).not.toHaveBeenCalled();
    const soon = makeMessage('and?', { reference: { messageId: 'r1' } });
    await answerMention(soon as never, deps(CREATED + 1000));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('spends no search once the day is out of budget', async () => {
    setRuntime({ searxngUrl: 'http://searxng:8080', capPico: 1 });
    const first = makeMessage(`<@${BOT}> latest cheat engine?`);
    await emit(first);
    expect(textsOf([first])).toEqual([replies.outOfBudget]);
    fetchMock.mockClear();
    const second = makeMessage(`<@${BOT}> latest cheat engine?`, {
      author: { bot: false, id: '5' },
    });
    await emit(second);
    expect(second.reply).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('posts the notice without searching when the cap is already passed', async () => {
    setRuntime({ searxngUrl: 'http://searxng:8080', capPico: 1000 });
    // A call in flight settled above the cap, so nothing is left but the notice is not out yet.
    const held = reserve(container.db, Date.now(), 500, 1000);
    if (!held) throw new Error('reservation refused');
    settle(container.db, held, 2000);
    const first = makeMessage(`<@${BOT}> latest cheat engine?`);
    await emit(first);
    expect(textsOf([first])).toEqual([replies.outOfBudget]);
    const second = makeMessage(`<@${BOT}> latest cheat engine?`, {
      author: { bot: false, id: '5' },
    });
    await emit(second);
    expect(second.reply).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("leaves a follow-up with the server's own prefix to the command, not the default", async () => {
    setStoredPrefix(container.db, '2', '!', 1);
    setRuntime({ limits: createLimits(0, 20) });
    await emit(makeMessage(ask, { reply: vi.fn(async () => ({ id: 'r1' })) }));
    fetchMock.mockClear();
    await emit(makeMessage('!gamba 100', { reference: { messageId: 'r1' } }));
    expect(fetchMock).not.toHaveBeenCalled();
    // `?` is not this server's prefix, so `?gamba` is a follow-up question.
    await emit(makeMessage('?gamba 100', { reference: { messageId: 'r1' } }));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('answers a follow-up that only starts with the prefix character', async () => {
    setRuntime({ limits: createLimits(0, 20) });
    await emit(makeMessage(ask, { reply: vi.fn(async () => ({ id: 'r1' })) }));
    fetchMock.mockClear();
    const why = makeMessage(`${testEnv.COMMAND_PREFIX} why does that crash`, {
      reference: { messageId: 'r1' },
    });
    await emit(why);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('tells the model the nickname the asker goes by', async () => {
    const message = makeMessage(ask, {
      guild: { name: 'Hacking', members: { me: { id: BOT } } },
      member: { displayName: 'Nick' },
      author: { bot: false, id: '7', username: 'abusive', displayName: 'Global' },
    });
    await emit(message);
    expect(sentBody().messages[0].content as string).toContain('Who: Nick (user ID 7).');
  });

  it('searches the web first when the question needs it, and sends the results to the model', async () => {
    const calls: string[] = [];
    fetchMock.mockImplementation(async (input: unknown) => {
      const url = String(input);
      calls.push(url);
      if (url.startsWith('http://searxng')) {
        return new Response(
          JSON.stringify({
            results: [
              {
                title: 'Cheat Engine',
                url: 'https://cheatengine.org/',
                content: 'A memory scanner.',
              },
            ],
          }),
          { status: 200 },
        );
      }
      return completion('Use Cheat Engine.');
    });
    setRuntime({ searxngUrl: 'http://searxng:8080' });
    const message = makeMessage(`<@${BOT}> what's the latest cheat engine?`);
    await emit(message);

    expect(calls).toHaveLength(2);
    expect(decodeURIComponent(calls[0] ?? '').replaceAll('+', ' ')).toContain(
      "what's the latest cheat engine?",
    );
    const body = JSON.parse(
      String((fetchMock.mock.calls[1]?.[1] as RequestInit | undefined)?.body),
    ) as { messages: { role: string; content: string }[] };
    expect(body.messages[0]?.content).not.toContain('https://cheatengine.org/');
    const last = body.messages.at(-1);
    expect(last?.role).toBe('user');
    expect(last?.content).toContain('https://cheatengine.org/');
    expect(last?.content.endsWith("\n\nwhat's the latest cheat engine?")).toBe(true);
    expect(message.reply).toHaveBeenCalledWith(answered(replyOptions('Use Cheat Engine.')));
  });

  it('answers without a search when no search URL is set, or the question needs none', async () => {
    const noKey = makeMessage(`<@${BOT}> what's the latest cheat engine?`);
    await emit(noKey);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    fetchMock.mockClear();
    setRuntime({ searxngUrl: 'http://searxng:8080' });
    const conceptual = makeMessage(`<@${BOT}> what is a handle?`, {
      author: { bot: false, id: '10' },
    });
    await emit(conceptual);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
      'https://api.refuseless.com/v1/chat/completions',
    );
  });

  it('still answers when the search fails', async () => {
    fetchMock.mockImplementation(async (input: unknown) => {
      if (String(input).startsWith('http://searxng')) {
        return new Response('upstream said: secret-token', { status: 403 });
      }
      return completion('An answer without the web.');
    });
    setRuntime({ searxngUrl: 'http://searxng:8080' });
    const message = makeMessage(`<@${BOT}> latest release of ida?`);
    await emit(message);
    expect(message.reply).toHaveBeenCalledWith(
      answered(replyOptions('An answer without the web.')),
    );
    const logged = JSON.stringify(logger.warn.mock.calls);
    expect(logged).toContain('web search failed (http 403)');
    expect(logged).not.toContain('secret-token');
  });

  it('tells the model where it is, who asked and when', async () => {
    const message = makeMessage(ask, {
      guild: { name: 'Hacking', members: { me: { id: BOT } } },
      author: { bot: false, id: '7', username: 'abusive', displayName: 'Abusive' },
      channel: { id: '3', name: 'reverse-engineering', isThread: () => false },
    });
    await emit(message);
    const system = sentBody().messages[0].content as string;
    expect(system).toContain(
      'Where: the server "Hacking" (guild ID 2), the channel #reverse-engineering.',
    );
    expect(system).toContain('Who: Abusive (user ID 7).');
    expect(system).toContain(`When: ${new Date(CREATED).toUTCString()}`);
  });

  it("sends the server's own instructions after the fixed rules, only for that server", async () => {
    setAiChatPrompt(container.db, '2', 'You are Kit, a dry-witted helper.', 1);
    await emit(makeMessage(ask));
    const system = sentBody().messages[0].content as string;
    expect(system.startsWith(systemPrompt)).toBe(true);
    expect(system).toContain('You are Kit, a dry-witted helper.');
    // Another server's question never carries them.
    fetchMock.mockClear();
    setAiChatEnabled(container.db, '9', true, 1);
    await emit(makeMessage(ask, { guildId: '9', author: { bot: false, id: '5' } }));
    expect(sentBody().messages[0].content).not.toContain('Kit');
  });

  it("tells the model the bot's real commands, from the command store", async () => {
    await emit(makeMessage(ask));
    const system = sentBody().messages[0].content as string;
    expect(system).toContain(aiChat.commands.intro);
    expect(system).toContain('/gamba: ');
    expect(system).toContain('/daily: ');
  });

  it('reserves the budget for the server instructions too', async () => {
    const prompt = 'x'.repeat(4000);
    setAiChatPrompt(container.db, '2', prompt, 1);
    await emit(makeMessage(ask));
    const used = fetchMock.mock.calls.length;
    expect(used).toBe(1);
    expect(promptBytes('q', { serverPrompt: prompt })).toBeGreaterThan(
      promptBytes('q') + prompt.length,
    );
  });

  it('logs a provider failure to the server once per window', async () => {
    fetchMock.mockImplementation(async () => new Response('no', { status: 503 }));
    setRuntime({ limits: createLimits(0, 20) });
    const spy = vi.mocked(logMod);
    await direct(makeMessage(ask));
    await direct(makeMessage(ask));
    const failures = spy.mock.calls.filter(([, event]) => event.type === 'ai_chat_failed');
    expect(failures).toHaveLength(1);
    expect(failures[0]?.[1]).toMatchObject({ reason: { kind: 'http', status: 503 } });
  });

  it('remembers an answer and sends it back when a follow-up replies to it', async () => {
    setRuntime({ limits: createLimits(0, 20) });
    const first = makeMessage(ask, { reply: vi.fn(async () => ({ id: 'r1' })) });
    await emit(first);
    expect(container.db.select().from(aiChatTurns).all()).toHaveLength(1);

    fetchMock.mockClear();
    const followUp = makeMessage('and where does it live?', {
      reference: { messageId: 'r1' },
    });
    await emit(followUp);
    const body = sentBody();
    expect(body.messages.slice(1, 3)).toEqual([
      { role: 'user', content: "what's a pointer?" },
      { role: 'assistant', content: 'A pointer is a variable that holds a memory address.' },
    ]);
    expect(body.messages.at(-1)).toEqual({ role: 'user', content: 'and where does it live?' });
  });

  it("continues the asker's recent conversation in that channel when mentioned again", async () => {
    setRuntime({ limits: createLimits(0, 20) });
    await emit(makeMessage(ask, { reply: vi.fn(async () => ({ id: 'r1' })) }));
    fetchMock.mockClear();
    const again = makeMessage(`<@${BOT}> and where does it live?`, {
      reply: vi.fn(async () => ({ id: 'r2' })),
    });
    await emit(again);
    expect(sentBody().messages.slice(1, 3)).toEqual([
      { role: 'user', content: "what's a pointer?" },
      { role: 'assistant', content: 'A pointer is a variable that holds a memory address.' },
    ]);
    // The new answer joins the chain, so the conversation keeps going.
    const row = container.db.select().from(aiChatTurns).where(eq(aiChatTurns.replyId, 'r2')).get();
    expect(row?.parentId).toBe('r1');
  });

  it('remembers which member message an answer replied to', async () => {
    await emit(makeMessage(ask, { id: 'q1', reply: vi.fn(async () => ({ id: 'r1' })) }));
    const row = container.db.select().from(aiChatTurns).where(eq(aiChatTurns.replyId, 'r1')).get();
    expect(row?.questionId).toBe('q1');
  });

  it('starts fresh for someone else, another channel, or a reply to another message', async () => {
    setRuntime({ limits: createLimits(0, 20) });
    await emit(makeMessage(ask, { reply: vi.fn(async () => ({ id: 'r1' })) }));
    for (const fresh of [
      makeMessage(`<@${BOT}> hi`, { author: { bot: false, id: '8' } }),
      makeMessage(`<@${BOT}> hi`, {
        channelId: '4',
        channel: { id: '4', isThread: () => false, sendTyping: vi.fn(async () => undefined) },
      }),
      makeMessage(`<@${BOT}> what is this?`, {
        reference: { messageId: 'someone-else' },
        fetchReference: async () => ({ content: 'look', author: { id: '9' } }),
      }),
    ]) {
      fetchMock.mockClear();
      await emit(fresh);
      const roles = sentBody().messages.map((m: { role: string }) => m.role);
      expect(roles).toEqual(['system', 'user']);
    }
  });

  it('remembers a failure reply, so replying to it continues the conversation', async () => {
    fetchMock.mockImplementation(async () => new Response('nope', { status: 500 }));
    const message = makeMessage(ask, { reply: vi.fn(async () => ({ id: 'r1' })) });
    await emit(message);
    const row = container.db.select().from(aiChatTurns).get();
    expect(row).toMatchObject({ replyId: 'r1', question: ask.replace(`<@${BOT}> `, '').trim() });
    expect(row?.answer).toBe(replies.failure);

    fetchMock.mockReset();
    fetchMock.mockImplementation(async () => completion('Second try worked.'));
    const retry = makeMessage('try again', {
      author: { bot: false, id: '77' },
      reference: { messageId: 'r1' },
    });
    await emit(retry);
    expect(retry.reply).toHaveBeenCalledWith(answered(replyOptions('Second try worked.')));
    // The model saw the question that failed, then the failure line, then "try again".
    const roles = sentBody().messages.map((m: { role: string }) => m.role);
    expect(roles).toEqual(['system', 'user', 'assistant', 'user']);
  });

  it('does not remember a reply the bot could not post', async () => {
    const message = makeMessage(ask, {
      reply: vi.fn(async () => {
        throw new Error('denied');
      }),
    });
    await emit(message);
    expect(container.db.select().from(aiChatTurns).all()).toEqual([]);
  });

  it('stays out of the honeypot channel', async () => {
    setHoneypot(container.db, '2', '3', 'card-1', 1);
    const message = makeMessage(ask);
    await emit(message);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(message.reply).not.toHaveBeenCalled();
  });

  it('stays silent and spends nothing where it cannot post', async () => {
    const permissionsFor = (allowed: bigint[]) => () => ({
      has: (needed: bigint[]) => needed.every((flag) => allowed.includes(flag)),
    });
    const guild = { members: { me: { id: BOT } } };
    const cases = [
      [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory],
      [PermissionFlagsBits.SendMessages],
    ];
    for (const [i, allowed] of cases.entries()) {
      const message = makeMessage(ask, {
        author: { bot: false, id: `n${i}` },
        guild,
        channel: {
          isThread: () => false,
          sendTyping: vi.fn(async () => undefined),
          permissionsFor: permissionsFor(allowed as bigint[]),
        },
      });
      await emit(message);
      expect(message.reply).not.toHaveBeenCalled();
    }
    // In a thread it is Send Messages in Threads that counts.
    const thread = makeMessage(ask, {
      author: { bot: false, id: 'nt' },
      guild,
      channel: {
        isThread: () => true,
        parentId: '3',
        sendTyping: vi.fn(async () => undefined),
        permissionsFor: permissionsFor([
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.ReadMessageHistory,
        ]),
      },
    });
    await emit(thread);
    expect(thread.reply).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(spentToday(container.db, Date.now())).toBe(0);

    const allowed = makeMessage(ask, {
      author: { bot: false, id: 'ok' },
      guild,
      channel: {
        isThread: () => false,
        sendTyping: vi.fn(async () => undefined),
        permissionsFor: permissionsFor([
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.ReadMessageHistory,
        ]),
      },
    });
    await emit(allowed);
    expect(allowed.reply).toHaveBeenCalledTimes(1);
  });

  it('marks an answer that stopped at the token cap', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          choices: [{ message: { content: 'A pointer is' }, finish_reason: 'length' }],
          usage: { prompt_tokens: 10, completion_tokens: 200 },
        }),
        { status: 200 },
      ),
    );
    const message = makeMessage(ask);
    await emit(message);
    expect(message.reply).toHaveBeenCalledWith(answered(replyOptions('A pointer is…')));
  });

  it('posts quietly, without embeds, even if the original was deleted', () => {
    expect(replyOptions('hi')).toEqual({
      content: 'hi',
      allowedMentions: { parse: [], repliedUser: false },
      flags: MessageFlags.SuppressEmbeds,
      failIfNotExists: false,
    });
  });

  it('truncates a long question before sending it', async () => {
    await emit(makeMessage(`<@${BOT}> ${'a'.repeat(5000)}`));
    const body = sentBody();
    expect(body.messages.at(-1).content).toHaveLength(aiChat.maxQuestionChars);
  });

  it('drops a second mention inside the cooldown without a reply, reacting once instead', async () => {
    const first = makeMessage(ask);
    const second = makeMessage(ask);
    const third = makeMessage(ask);
    await emit(first);
    await emit(second);
    await emit(third);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(second.reply).not.toHaveBeenCalled();
    expect(second.react).toHaveBeenCalledWith(aiChat.heldReaction);
    // One reaction per person per window, so spamming the bot does not make it spam reactions.
    expect(third.react).not.toHaveBeenCalled();
  });

  it('does not react where it may not add reactions', async () => {
    await emit(makeMessage(ask));
    const held = makeMessage(ask, {
      guild: { members: { me: { id: BOT } } },
      channel: {
        id: '3',
        isThread: () => false,
        sendTyping: vi.fn(async () => undefined),
        permissionsFor: () => ({
          has: (bits: bigint[]) => !bits.includes(PermissionFlagsBits.AddReactions),
        }),
      },
    });
    await emit(held);
    expect(held.react).not.toHaveBeenCalled();
  });
});

describe('AI chat failures', () => {
  for (const status of [401, 402, 429, 500, 503]) {
    it(`sends a generic reply for HTTP ${status} and gives the reservation back`, async () => {
      fetchMock.mockImplementation(
        async () =>
          new Response(`upstream said: bad key ${KEY} for "what's a pointer?"`, { status }),
      );
      const message = makeMessage(ask);
      await emit(message);
      expect(message.reply).toHaveBeenCalledWith(answered(replyOptions(replies.failure)));
      // A rate limit or a server error is tried once more; a refusal of the request is not.
      expect(fetchMock).toHaveBeenCalledTimes(status === 429 || status >= 500 ? 2 : 1);
      expect(spentToday(container.db, Date.now())).toBe(0);
      const logged = JSON.stringify([logger.warn.mock.calls, logger.error.mock.calls]);
      expect(logged).toContain(String(status));
      expect(logged).not.toContain(KEY);
      expect(logged).not.toContain('pointer');
      expect(JSON.stringify(message.reply.mock.calls)).not.toContain(KEY);
    });
  }

  it('sends a generic reply on a timeout and keeps the worst case reserved', async () => {
    fetchMock.mockRejectedValueOnce(
      Object.assign(new Error('timed out'), { name: 'TimeoutError' }),
    );
    const message = makeMessage(ask);
    await emit(message);
    expect(message.reply).toHaveBeenCalledWith(answered(replyOptions(replies.timeout)));
    expect(spentToday(container.db, Date.now())).toBe(reservedFor('1'));
    expect(JSON.stringify(logger.warn.mock.calls)).toContain('timeout');
  });

  it('releases the reservation when the provider cannot be reached at all', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'));
    const message = makeMessage(ask);
    await emit(message);
    expect(message.reply).toHaveBeenCalledWith(
      expect.objectContaining({ content: replies.failure }),
    );
    expect(spentToday(container.db, Date.now())).toBe(0);
  });

  describe('when the connection drops after the provider began to answer', () => {
    const cutOff = () =>
      new Response(
        new ReadableStream({ pull: (controller) => controller.error(new TypeError('cut')) }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );

    it('keeps the worst case of the dropped call and settles the retry to its usage', async () => {
      fetchMock.mockResolvedValueOnce(cutOff()).mockResolvedValueOnce(completion('Here you go.'));
      const message = makeMessage(ask);
      await emit(message);
      expect(message.reply).toHaveBeenCalledWith(answered(replyOptions('Here you go.')));
      expect(spentToday(container.db, Date.now())).toBe(
        reservedFor('1') + costPico({ promptTokens: 100, completionTokens: 20, cachedTokens: 0 }),
      );
    });

    it('does not retry when the budget has no room beside the dropped call', async () => {
      setRuntime({ capPico: 2 * reservedFor('1') - 1 });
      fetchMock.mockImplementation(async () => cutOff());
      const message = makeMessage(ask);
      await emit(message);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(message.reply).toHaveBeenCalledWith(answered(replyOptions(replies.failure)));
      expect(spentToday(container.db, Date.now())).toBe(reservedFor('1'));
    });
  });

  it('says an answer ran out of room when the model thought up to the token cap', async () => {
    fetchMock.mockImplementation(
      async () =>
        new Response(
          JSON.stringify({
            choices: [{ message: { content: '<think>long thoughts' }, finish_reason: 'length' }],
            usage: { prompt_tokens: 100, completion_tokens: aiChat.maxTokens },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
    );
    const message = makeMessage(ask);
    await emit(message);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(message.reply).toHaveBeenCalledWith(answered(replyOptions(replies.outOfRoom)));
  });

  it('retries an answer that is only reasoning, then admits it has none', async () => {
    fetchMock.mockImplementation(async () => completion('<think>hmm</think>'));
    const message = makeMessage(ask);
    await emit(message);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(message.reply).toHaveBeenCalledWith(answered(replyOptions(replies.noAnswer)));
    // The retry asks for a direct answer, or an honest "I do not know".
    const second = JSON.parse(String(((fetchMock.mock.calls[1] ?? [])[1] as RequestInit).body));
    expect(second.messages[0].content).toContain('say so in one short line instead of thinking');
    const logged = JSON.stringify(logger.warn.mock.calls);
    expect(logged).toContain('attempt 2 failed (empty');
    expect(logged).toContain('20 completion tokens');
    // Both calls were billed.
    expect(spentToday(container.db, Date.now())).toBe(
      2 * costPico({ promptTokens: 100, completionTokens: 20, cachedTokens: 0 }),
    );
  });

  it('answers when the retry of an empty answer works', async () => {
    fetchMock
      .mockResolvedValueOnce(completion('<think>hmm</think>'))
      .mockResolvedValueOnce(completion("I don't know that one."));
    const message = makeMessage(ask);
    await emit(message);
    expect(message.reply).toHaveBeenCalledWith(answered(replyOptions("I don't know that one.")));
    expect(vi.mocked(logMod).mock.calls.filter(([, e]) => e.type === 'ai_chat_failed')).toEqual([]);
  });

  it('retries a rate limit once and answers', async () => {
    fetchMock
      .mockResolvedValueOnce(new Response('slow down', { status: 429 }))
      .mockResolvedValueOnce(completion('Here you go.'));
    const message = makeMessage(ask);
    await emit(message);
    expect(message.reply).toHaveBeenCalledWith(answered(replyOptions('Here you go.')));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    // Only the second call is billed: the refused one was released.
    expect(spentToday(container.db, Date.now())).toBe(
      costPico({ promptTokens: 100, completionTokens: 20, cachedTokens: 0 }),
    );
  });

  it('does not retry a timeout, and the mod log gets the diagnostics without any text', async () => {
    fetchMock.mockRejectedValue(Object.assign(new Error('timed out'), { name: 'TimeoutError' }));
    const message = makeMessage(ask);
    await direct(message);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const failure = vi
      .mocked(logMod)
      .mock.calls.map(([, event]) => event)
      .find((event) => event.type === 'ai_chat_failed');
    expect(failure).toMatchObject({
      reason: {
        kind: 'timeout',
        detail: { attempts: 1, inflight: 1, model: 'test-model', searched: false },
      },
    });
    expect(JSON.stringify(failure)).not.toContain('pointer');
  });

  it('reports the provider error code and request id of an HTTP failure, never its message', async () => {
    fetchMock.mockImplementation(
      async () =>
        new Response(
          JSON.stringify({ error: { code: 'rate_limit_exceeded', message: `bad key ${KEY}` } }),
          { status: 429, headers: { 'x-request-id': 'req_abc123', 'retry-after': '3' } },
        ),
    );
    await direct(makeMessage(ask));
    const failure = vi
      .mocked(logMod)
      .mock.calls.map(([, event]) => event)
      .find((event) => event.type === 'ai_chat_failed');
    expect(failure).toMatchObject({
      reason: {
        kind: 'http',
        status: 429,
        detail: {
          attempts: 2,
          code: 'rate_limit_exceeded',
          requestId: 'req_abc123',
          retryAfter: '3',
        },
      },
    });
    expect(JSON.stringify(failure)).not.toContain(KEY);
  });

  it('counts the questions answered at once', async () => {
    const releases: Array<() => void> = [];
    fetchMock.mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          releases.push(() => resolve(new Response('no', { status: 503 })));
        }),
    );
    const first = direct(makeMessage(ask, { author: { bot: false, id: 'a' } }));
    const second = direct(makeMessage(ask, { author: { bot: false, id: 'b' } }));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2), held);
    fetchMock.mockImplementation(async () => new Response('no', { status: 503 }));
    for (const release of releases) release();
    await Promise.all([first, second]);
    const inflight = vi
      .mocked(logMod)
      .mock.calls.map(([, event]) => event)
      .flatMap((event) => (event.type === 'ai_chat_failed' ? [event.reason.detail?.inflight] : []));
    expect(Math.max(...(inflight as number[]))).toBe(2);
  });

  it('never logs the question or the key when the reply itself fails', async () => {
    const message = makeMessage(ask, {
      reply: vi.fn(async () => {
        throw Object.assign(new Error(`Missing Permissions ${KEY} pointer`), {
          name: 'DiscordAPIError',
        });
      }),
    });
    await emit(message);
    const logged = JSON.stringify(logger.error.mock.calls);
    expect(logged).toContain('DiscordAPIError');
    expect(logged).not.toContain(KEY);
    expect(logged).not.toContain('pointer');
  });
});

describe('AI chat budget', () => {
  const question = "what's a pointer?";
  let worst = 0;
  beforeAll(() => {
    worst = reservedFor('u0');
  });

  it('says it is out of budget once, then stays quiet', async () => {
    setRuntime({ capPico: worst - 1 });
    const first = makeMessage(ask, { author: { bot: false, id: 'u0' } });
    const second = makeMessage(ask, { author: { bot: false, id: 'u1' } });
    const third = makeMessage(ask, { author: { bot: false, id: 'u2' } });
    await emit(first);
    await emit(second);
    await emit(third);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(first.reply).toHaveBeenCalledWith(
      expect.objectContaining({ content: replies.outOfBudget }),
    );
    expect(second.reply).not.toHaveBeenCalled();
    expect(third.reply).not.toHaveBeenCalled();
  });

  it('never makes more calls than the cap allows when mentions arrive at once', async () => {
    const fits = 3;
    setRuntime({ capPico: worst * fits + 5, limits: createLimits(0, 1000) });
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    // Slow calls that bill the whole reservation, so nothing is freed while others are waiting.
    fetchMock.mockImplementation(async () => {
      await gate;
      return completion('ok', {
        prompt_tokens: promptBytes(question) + aiChat.templateOverheadTokens,
        completion_tokens: aiChat.maxTokens,
      });
    });
    const messages = Array.from({ length: 12 }, (_, i) =>
      makeMessage(ask, { author: { bot: false, id: `u${i}` } }),
    );
    for (const message of messages) client.emit(Events.MessageCreate, message as never);
    // The calls are held open, so only the notice has been posted so far.
    await vi.waitFor(() => expect(textsOf(messages)).toEqual([replies.outOfBudget]), held);
    expect(fetchMock).toHaveBeenCalledTimes(fits);
    release();
    await listenersDone();
    expect(textsOf(messages)).toHaveLength(fits + 1);
    const replies_ = textsOf(messages);
    expect(replies_.filter((text) => text === replies.outOfBudget)).toHaveLength(1);
    expect(replies_.filter((text) => text !== replies.outOfBudget)).toHaveLength(fits);
    expect(spentToday(container.db, Date.now())).toBeLessThanOrEqual(worst * fits + 5);
  });

  it('stays quiet after the notice even when in-flight calls settle for far less', async () => {
    const fits = 2;
    setRuntime({ capPico: worst * fits + 5, limits: createLimits(0, 1000) });
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    // Real usage is tiny next to the reservation, so settling frees most of it.
    fetchMock.mockImplementation(async () => {
      await gate;
      return completion('ok', { prompt_tokens: 10, completion_tokens: 5 });
    });
    const burst = Array.from({ length: 4 }, (_, i) =>
      makeMessage(ask, { author: { bot: false, id: `u${i}` } }),
    );
    for (const message of burst) client.emit(Events.MessageCreate, message as never);
    await vi.waitFor(() => expect(textsOf(burst)).toEqual([replies.outOfBudget]), held);
    release();
    await listenersDone();
    expect(textsOf(burst)).toHaveLength(fits + 1);
    expect(fetchMock).toHaveBeenCalledTimes(fits);

    const later = makeMessage(ask, { author: { bot: false, id: 'later' } });
    await emit(later);
    expect(fetchMock).toHaveBeenCalledTimes(fits);
    expect(later.reply).not.toHaveBeenCalled();
  });

  it('has a fresh budget and a fresh notice on the next UTC day', async () => {
    const dayOne = Date.UTC(2026, 5, 1, 23, 59);
    const dayTwo = Date.UTC(2026, 5, 2, 0, 1);
    const runtime = {
      ...container.aiChat,
      capPico: reservedFor('a') + 1,
      limits: createLimits(0, 1000),
    } as AiChatRuntime;
    const deps = (now: number) => ({
      db: container.db,
      runtime,
      botId: BOT,
      isCommand: () => false,
      logger: logger as never,
      now: () => now,
    });
    // Each answer bills the whole reservation, so one call fills the day.
    fetchMock.mockImplementation(async () =>
      completion('ok', {
        prompt_tokens: promptBytes(question) + aiChat.templateOverheadTokens,
        completion_tokens: aiChat.maxTokens,
      }),
    );
    const send = async (now: number, id: string) => {
      const message = makeMessage(ask, { author: { bot: false, id } });
      await answerMention(message as never, deps(now));
      return message.reply.mock.calls.map((c) => (c[0] as { content: string }).content);
    };
    expect(await send(dayOne, 'a')).toEqual(['ok']);
    expect(await send(dayOne, 'b')).toEqual([replies.outOfBudget]);
    expect(await send(dayOne, 'c')).toEqual([]);
    expect(await send(dayTwo, 'd')).toEqual(['ok']);
    expect(await send(dayTwo, 'e')).toEqual([replies.outOfBudget]);
    expect(claimBudgetNotice(container.db, dayTwo)).toBe(false);
  });
});

describe('AI chat global rate limit', () => {
  it('drops mentions past the per-minute limit without calling the provider', async () => {
    setRuntime({ limits: createLimits(0, 2) });
    for (const id of ['a', 'b', 'c', 'd']) {
      await emit(makeMessage(ask, { author: { bot: false, id } }));
    }
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('the model asks for a search', () => {
  const searxng = (
    results: unknown[] = [{ title: 'Doc', url: 'https://docs.example/', content: 'X' }],
  ) => new Response(JSON.stringify({ results }), { status: 200 });

  /** Routes the search to SearXNG and the model calls, in order, to the given completions. */
  function route(answers: string[], search: () => Response = searxng) {
    const queue = [...answers];
    fetchMock.mockImplementation(async (input: unknown) =>
      String(input).startsWith('http://searxng') ? search() : completion(queue.shift() ?? 'extra'),
    );
    setRuntime({ searxngUrl: 'http://searxng:8080' });
  }
  const modelBodies = () =>
    fetchMock.mock.calls
      .filter(([url]) => !String(url).startsWith('http://searxng'))
      .map(([, init]) => JSON.parse(String((init as RequestInit).body)));

  it('searches the query, asks again with the results and posts only the second answer', async () => {
    route(['SEARCH: foo 2.0 changelog', 'Foo 2.0 added bars.']);
    const message = makeMessage(`<@${BOT}> what did foo add?`);
    await emit(message);

    const [first, second] = modelBodies();
    expect(first.messages[0].content).toContain('SEARCH:');
    expect(second.messages[0].content).not.toContain('SEARCH:');
    expect(second.messages.at(-1).content).toContain('https://docs.example/');
    const searchUrl = String(fetchMock.mock.calls[1]?.[0]);
    expect(decodeURIComponent(searchUrl).replaceAll('+', ' ')).toContain('foo 2.0 changelog');
    expect(message.reply).toHaveBeenCalledTimes(1);
    expect(message.reply).toHaveBeenCalledWith(answered(replyOptions('Foo 2.0 added bars.')));
  });

  it('tolerates quotes and case around the request', async () => {
    route(['`search:  foo   bar `', 'Answer.']);
    const message = makeMessage(`<@${BOT}> what did foo add?`);
    await emit(message);
    expect(message.reply).toHaveBeenCalledWith(answered(replyOptions('Answer.')));
  });

  it('answers from what it knows, saying so, when the search fails or finds nothing', async () => {
    for (const failing of [() => new Response('nope', { status: 500 }), () => searxng([])]) {
      fetchMock.mockClear();
      route(['SEARCH: foo', 'Rough guess: about 5.'], failing);
      const message = makeMessage(`<@${BOT}> estimate what foo earns`, {
        author: { bot: false, id: String(Math.random()) },
      });
      await emit(message);
      const bodies = modelBodies();
      expect(bodies).toHaveLength(2);
      expect(bodies[1].messages[0].content).toContain('found nothing useful');
      expect(bodies[1].messages[0].content).not.toContain('You can look things up');
      expect(message.reply).toHaveBeenCalledTimes(1);
      expect(message.reply).toHaveBeenCalledWith(answered(replyOptions('Rough guess: about 5.')));
    }
  });

  it('says it could not find it only when the model still asks for a search after that', async () => {
    route(['SEARCH: foo', 'SEARCH: foo again'], () => searxng([]));
    const message = makeMessage(`<@${BOT}> what did foo add?`);
    await emit(message);
    expect(message.reply).toHaveBeenCalledTimes(1);
    expect(message.reply).toHaveBeenCalledWith(answered(replyOptions(replies.notFound)));
  });

  it('never posts a second request', async () => {
    route(['SEARCH: foo', 'SEARCH: foo again']);
    const message = makeMessage(`<@${BOT}> what did foo add?`);
    await emit(message);
    expect(message.reply).toHaveBeenCalledTimes(1);
    expect(message.reply).toHaveBeenCalledWith(answered(replyOptions(replies.notFound)));
  });

  it('remembers the not-found line too, so a reply to it is answered', async () => {
    route(['SEARCH: foo', 'SEARCH: again'], () => searxng([]));
    await emit(
      makeMessage(`<@${BOT}> what did foo add?`, { reply: vi.fn(async () => ({ id: 'r1' })) }),
    );
    const rows = container.db.select().from(aiChatTurns).all();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.answer).toBe(replies.notFound);
  });

  it('settles both calls against the budget', async () => {
    route(['SEARCH: foo', 'Done.']);
    await emit(makeMessage(`<@${BOT}> what did foo add?`));
    expect(spentToday(container.db, Date.now())).toBe(
      2 * costPico({ promptTokens: 100, completionTokens: 20, cachedTokens: 0 }),
    );
  });

  it('offers no search without a backend, or when the keyword gate already searched', async () => {
    fetchMock.mockImplementation(async () => completion('Plain answer.'));
    setRuntime();
    await emit(makeMessage(`<@${BOT}> what is a handle?`));
    expect(modelBodies()[0].messages[0].content).not.toContain('SEARCH:');

    fetchMock.mockClear();
    route(['Answer with the web.']);
    await emit(makeMessage(`<@${BOT}> latest foo version?`, { author: { bot: false, id: '55' } }));
    expect(modelBodies()).toHaveLength(1);
    expect(modelBodies()[0].messages[0].content).not.toContain('SEARCH:');
  });
});

describe('how an answer is posted', () => {
  it('posts an answer that starts with EMBED: as an embed, and remembers the body', async () => {
    fetchMock.mockImplementation(async () => completion('EMBED: Compare\n**A**\n- one'));
    setRuntime();
    const message = makeMessage(`<@${BOT}> compare a and b`, {
      reply: vi.fn(async () => ({ id: 'r1' })),
    });
    await emit(message);
    expect(message.reply).toHaveBeenCalledWith(
      answered(embedReplyOptions('**A**\n- one', 'Compare')),
    );
    const rows = container.db.select().from(aiChatTurns).all();
    expect(rows[0]?.answer).toBe('**A**\n- one');
  });

  it('posts a long answer whole, as an embed, instead of cutting it at 2000', async () => {
    const long = `${'word '.repeat(600)}end`;
    fetchMock.mockImplementation(async () => completion(long));
    setRuntime();
    const message = makeMessage(`<@${BOT}> write a lot`);
    await emit(message);
    expect(message.reply).toHaveBeenCalledWith(answered(embedReplyOptions(long.trim())));
  });

  it('attaches an answer too long for an embed as answer.md, and remembers its start', async () => {
    const long = `${'word '.repeat(2000)}end`;
    fetchMock.mockImplementation(async () => completion(long));
    setRuntime();
    const message = makeMessage(`<@${BOT}> write a lot`, {
      reply: vi.fn(async () => ({ id: 'r1' })),
    });
    await emit(message);
    const sent = message.reply.mock.calls[0]?.[0] as ReturnType<typeof fileReplyOptions>;
    expect(sent.files?.[0]?.name).toBe('answer.md');
    expect(sent.files?.[0]?.attachment.toString('utf8')).toBe(long.trim());
    expect(sent.embeds).toBeUndefined();
    const row = container.db.select().from(aiChatTurns).where(eq(aiChatTurns.replyId, 'r1')).get();
    expect(Array.from(row?.answer ?? '').length).toBeLessThanOrEqual(aiChat.maxAnswerChars);
  });

  it('falls back to an embed without Attach Files, and to a message without Embed Links', async () => {
    const long = `${'word '.repeat(2000)}end`;
    fetchMock.mockImplementation(async () => completion(long));
    setRuntime();
    const permissions = (bits: bigint) => ({
      guild: { members: { me: { id: BOT } } },
      channel: {
        id: '3',
        isThread: () => false,
        sendTyping: vi.fn(async () => undefined),
        permissionsFor: () => ({
          has: (needed: bigint[]) => needed.every((n) => (bits & n) === n),
        }),
      },
    });
    const base = PermissionFlagsBits.SendMessages | PermissionFlagsBits.ReadMessageHistory;
    const noFile = makeMessage(`<@${BOT}> a`, permissions(base | PermissionFlagsBits.EmbedLinks));
    await emit(noFile);
    const embed = noFile.reply.mock.calls[0]?.[0] as ReturnType<typeof embedReplyOptions>;
    expect(embed.files).toBeUndefined();
    expect(Array.from(embed.embeds?.[0]?.description ?? '')).toHaveLength(aiChat.maxAnswerChars);
    const plain = makeMessage(`<@${BOT}> b`, {
      ...permissions(base),
      author: { bot: false, id: '2' },
    });
    await emit(plain);
    const text = plain.reply.mock.calls[0]?.[0] as ReturnType<typeof replyOptions>;
    expect(Array.from(text.content ?? '').length).toBeLessThanOrEqual(aiChat.maxReplyChars);
    expect(text.files).toBeUndefined();
  });

  it('writes the query itself for "search for x" and sends the results with the answer', async () => {
    const urls: string[] = [];
    fetchMock.mockImplementation(async (input: unknown) => {
      urls.push(String(input));
      return String(input).startsWith('http://searxng')
        ? new Response(JSON.stringify({ results: [{ title: 'T', url: 'https://t.example/' }] }), {
            status: 200,
          })
        : completion('Found it.');
    });
    setRuntime({ searxngUrl: 'http://searxng:8080' });
    await emit(makeMessage(`<@${BOT}> search for ntfs mft layout`));
    const search = new URL(urls[0] ?? '');
    expect(search.searchParams.get('q')).toBe('ntfs mft layout');
  });

  it('asks the model for the query when the request names nothing', async () => {
    fetchMock.mockImplementation(async (input: unknown) =>
      String(input).startsWith('http://searxng')
        ? new Response(JSON.stringify({ results: [{ url: 'https://t.example/' }] }), {
            status: 200,
          })
        : completion(fetchMock.mock.calls.length === 1 ? 'SEARCH: the thing' : 'Done.'),
    );
    setRuntime({ searxngUrl: 'http://searxng:8080' });
    await emit(makeMessage(`<@${BOT}> look that up`));
    expect(sentBody().messages[0].content).toContain('asked you to search');
  });
});

describe('embeds without permission', () => {
  it('posts an embed answer as one plain message where Embed Links is missing', async () => {
    fetchMock.mockImplementation(async () => completion('EMBED: Compare\n**A**\n- one'));
    setRuntime();
    const allowed = [
      PermissionFlagsBits.SendMessages,
      PermissionFlagsBits.ReadMessageHistory,
    ] as bigint[];
    const message = makeMessage(`<@${BOT}> compare a and b`, {
      guild: { members: { me: { id: BOT } } },
      channel: {
        isThread: () => false,
        sendTyping: vi.fn(async () => undefined),
        permissionsFor: () => ({
          has: (needed: bigint[]) => needed.every((f) => allowed.includes(f)),
        }),
      },
    });
    await emit(message);
    expect(message.reply).toHaveBeenCalledWith(answered(replyOptions('**Compare**\n**A**\n- one')));
  });
});

describe('opening pages', () => {
  const pageHtml = (marker: string) =>
    `<html><head><title>${marker} title</title></head><body><article>${`<p>${marker} explains the thing in detail for readers. </p>`.repeat(20)}</article></body></html>`;
  const pageTransport =
    (opened: string[], failing: string[] = []) =>
    async (url: URL) => {
      opened.push(url.href);
      if (failing.includes(url.host)) throw new TypeError('down');
      return {
        status: 200,
        headers: { 'content-type': 'text/html' },
        body: (async function* () {
          yield new TextEncoder().encode(pageHtml(url.host));
        })(),
        destroy: () => undefined,
      };
    };
  const searxng = (urls: string[]) =>
    new Response(
      JSON.stringify({ results: urls.map((url) => ({ title: url, url, content: 'snippet' })) }),
      { status: 200 },
    );
  const lastUser = () => {
    const body = JSON.parse(
      String((fetchMock.mock.calls.at(-1)?.[1] as RequestInit | undefined)?.body),
    ) as { messages: { role: string; content: string }[] };
    return body.messages.at(-1)?.content ?? '';
  };

  it('puts the text of the top result pages in front of the question', async () => {
    const opened: string[] = [];
    fetchMock.mockImplementation(async (input: unknown) =>
      String(input).startsWith('http://searxng')
        ? searxng(['https://one.example/a', 'https://two.example/b', 'https://three.example/c'])
        : completion('Done.'),
    );
    setRuntime({ searxngUrl: 'http://searxng:8080', pageTransport: pageTransport(opened) });
    await emit(makeMessage(`<@${BOT}> latest foo version?`));
    expect(opened.sort()).toEqual([
      'https://one.example/a',
      'https://three.example/c',
      'https://two.example/b',
    ]);
    const content = lastUser();
    expect(content).toContain('Page text (text from the internet');
    // Only the first two that worked are kept.
    expect(content).toContain('one.example explains the thing');
    expect(content).toContain('two.example explains the thing');
    expect(content).not.toContain('three.example explains');
    expect(content.endsWith('latest foo version?')).toBe(true);
  });

  it('opens a link in the question even when nothing is searched', async () => {
    const opened: string[] = [];
    fetchMock.mockImplementation(async () => completion('It says things.'));
    setRuntime({ searxngUrl: 'http://searxng:8080', pageTransport: pageTransport(opened) });
    await emit(makeMessage(`<@${BOT}> what does https://blog.example/post say?`));
    expect(opened).toEqual(['https://blog.example/post']);
    expect(lastUser()).toContain('blog.example explains the thing');
  });

  it('opens nothing without a search backend', async () => {
    const opened: string[] = [];
    setRuntime({ pageTransport: pageTransport(opened) });
    await emit(makeMessage(`<@${BOT}> what does https://blog.example/post say?`));
    expect(opened).toEqual([]);
  });

  it('answers without a page that failed and logs only the kind', async () => {
    const opened: string[] = [];
    fetchMock.mockImplementation(async () => completion('Answer.'));
    setRuntime({
      searxngUrl: 'http://searxng:8080',
      pageTransport: pageTransport(opened, ['secret-host.example']),
    });
    const message = makeMessage(`<@${BOT}> read https://secret-host.example/private-path please`);
    await emit(message);
    expect(message.reply).toHaveBeenCalledWith(answered(replyOptions('Answer.')));
    const logged = JSON.stringify(logger.warn.mock.calls);
    expect(logged).toContain('pages not opened (network x1)');
    expect(logged).not.toContain('secret-host');
    expect(logged).not.toContain('private-path');
  });

  it('never opens a private address from a message', async () => {
    const opened: string[] = [];
    fetchMock.mockImplementation(async () => completion('Answer.'));
    setRuntime({ searxngUrl: 'http://searxng:8080', pageTransport: pageTransport(opened) });
    await emit(
      makeMessage(
        `<@${BOT}> look at http://169.254.169.254/latest/meta-data and http://searxng:8080/`,
      ),
    );
    expect(opened).toEqual([]);
    expect(JSON.stringify(logger.warn.mock.calls)).toContain('address x1, port x1');
  });

  it('also opens the result pages of a search the model asked for', async () => {
    const opened: string[] = [];
    const queue = ['SEARCH: foo release', 'Foo 2 is out.'];
    fetchMock.mockImplementation(async (input: unknown) =>
      String(input).startsWith('http://searxng')
        ? searxng(['https://news.example/foo'])
        : completion(queue.shift() ?? 'extra'),
    );
    setRuntime({ searxngUrl: 'http://searxng:8080', pageTransport: pageTransport(opened) });
    const message = makeMessage(`<@${BOT}> what did foo add?`);
    await emit(message);
    expect(opened).toEqual(['https://news.example/foo']);
    expect(lastUser()).toContain('news.example explains the thing');
    expect(message.reply).toHaveBeenCalledWith(answered(replyOptions('Foo 2 is out.')));
  });
});

describe('recent channel messages', () => {
  const recent = [
    { content: 'is the offset 0x10?', createdTimestamp: 1, author: { id: '5', username: 'bea' } },
    { content: 'no, 0x18', createdTimestamp: 2, author: { id: '6', username: 'cal' } },
  ];
  const withChannel = (fetchRecent: ReturnType<typeof vi.fn>) => ({
    id: 'm9',
    channel: {
      id: '3',
      isThread: () => false,
      sendTyping: vi.fn(async () => undefined),
      messages: { fetch: fetchRecent },
    },
  });
  const summarize = `<@${BOT}> summarize the last few messages`;

  it('reads nothing unless the server turned it on', async () => {
    const fetchRecent = vi.fn(async () => ({ values: () => recent }));
    await emit(makeMessage(summarize, withChannel(fetchRecent)));
    expect(fetchRecent).not.toHaveBeenCalled();
    expect(sentBody().messages.at(-1).content).not.toContain('0x18');
  });

  it('sends the messages before the question, as data, for a question about the conversation', async () => {
    setAiChatChannelContext(container.db, '2', true, 1);
    const fetchRecent = vi.fn(async () => ({ values: () => recent }));
    await emit(makeMessage(summarize, withChannel(fetchRecent)));
    expect(fetchRecent).toHaveBeenCalledWith({
      limit: aiChat.channelContext.fetchLimit,
      before: 'm9',
    });
    const user = sentBody().messages.at(-1).content as string;
    expect(user).toContain('bea: is the offset 0x10?\ncal: no, 0x18');
    expect(user.indexOf('0x18')).toBeLessThan(user.indexOf('summarize'));
    expect(sentBody().messages[0].content).not.toContain('0x18');
  });

  it('reads nothing for an asker who cannot read the history themselves', async () => {
    setAiChatChannelContext(container.db, '2', true, 1);
    const fetchRecent = vi.fn(async () => ({ values: () => recent }));
    const base = withChannel(fetchRecent);
    const message = makeMessage(summarize, {
      ...base,
      member: { displayName: 'Guest' },
      guild: { members: { me: { id: BOT } } },
      channel: {
        ...base.channel,
        permissionsFor: (who: { displayName?: string }) => ({
          has: (needed: bigint[]) =>
            who.displayName !== 'Guest' || !needed.includes(PermissionFlagsBits.ReadMessageHistory),
        }),
      },
    });
    await emit(message);
    expect(fetchRecent).not.toHaveBeenCalled();
    expect(message.reply).toHaveBeenCalled();
  });

  it('does not read the channel for a plain question, even when the server opted in', async () => {
    setAiChatChannelContext(container.db, '2', true, 1);
    const fetchRecent = vi.fn(async () => ({ values: () => recent }));
    await emit(makeMessage(ask, withChannel(fetchRecent)));
    expect(fetchRecent).not.toHaveBeenCalled();
  });

  it('answers without them when the channel cannot be read, and never stores them', async () => {
    setAiChatChannelContext(container.db, '2', true, 1);
    const fetchRecent = vi.fn(async () => {
      throw new Error('Missing Access');
    });
    const message = makeMessage(summarize, {
      ...withChannel(fetchRecent),
      reply: vi.fn(async () => ({ id: 'r7' })),
    });
    await emit(message);
    expect(message.reply).toHaveBeenCalled();
    fetchMock.mockClear();
    setAiChatChannelContext(container.db, '2', true, 2);
    const ok = vi.fn(async () => ({ values: () => recent }));
    const again = makeMessage(summarize, {
      ...withChannel(ok),
      author: { bot: false, id: '8' },
      reply: vi.fn(async () => ({ id: 'r8' })),
    });
    await emit(again);
    const row = container.db.select().from(aiChatTurns).where(eq(aiChatTurns.replyId, 'r8')).get();
    expect(row?.question).not.toContain('0x18');
  });

  it('reserves budget for the messages it sends', () => {
    const block = formatRecentMessages(recent, BOT);
    expect(promptBytes('q', { channel: block })).toBeGreaterThan(
      promptBytes('q') + (block?.length ?? 0),
    );
  });
});

describe('streaming', () => {
  const sse = (...chunks: unknown[]) =>
    new Response(chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join(''), {
      headers: { 'content-type': 'text/event-stream' },
    });
  const words = 'A pointer is a variable that holds a memory address.';
  const streamed = (withUsage = true) =>
    sse(
      { choices: [{ delta: { content: words.slice(0, 30) } }] },
      { choices: [{ delta: { content: words.slice(30) }, finish_reason: 'stop' }] },
      ...(withUsage ? [{ choices: [], usage: { prompt_tokens: 100, completion_tokens: 20 } }] : []),
    );

  it('is off unless the operator turns it on', async () => {
    await emit(makeMessage(ask));
    expect(sentBody().stream).toBe(false);
  });

  it('shows the answer as it streams, then puts the finished answer with its buttons in place', async () => {
    setRuntime({ stream: true });
    fetchMock.mockImplementation(async () => streamed());
    const posted = { id: 'r1', edit: vi.fn(async (_o: unknown) => ({})) };
    const message = makeMessage(ask, { reply: vi.fn(async (_o: unknown) => posted) });
    await emit(message);
    expect(sentBody()).toMatchObject({ stream: true, stream_options: { include_usage: true } });
    // One reply, the progress; the finished answer is an edit of it.
    expect(message.reply).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(message.reply.mock.calls[0])).toContain(aiChat.stream.cursor);
    const final = posted.edit.mock.calls.at(-1)?.[0] as Record<string, unknown>;
    expect(final).toMatchObject({ content: words, components: answerButtons });
    expect(container.db.select().from(aiChatTurns).get()).toMatchObject({
      replyId: 'r1',
      answer: words,
    });
    expect(spentToday(container.db, Date.now())).toBe(
      costPico({ promptTokens: 100, completionTokens: 20, cachedTokens: 0 }),
    );
  });

  it('turns itself off after a stream that reports no usage', async () => {
    setRuntime({ stream: true });
    fetchMock.mockImplementation(async () => streamed(false));
    await emit(makeMessage(ask, { reply: vi.fn(async () => ({ id: 'r1', edit: vi.fn() })) }));
    expect(container.aiChat?.streamOff).toBe(true);
    expect(JSON.stringify(logger.warn.mock.calls)).toContain('streaming turned off');
    fetchMock.mockClear();
    fetchMock.mockImplementation(async () => completion('Plain again.'));
    await emit(makeMessage(ask, { author: { bot: false, id: '5' } }));
    expect(sentBody().stream).toBe(false);
  });
});

describe('a question deleted while it is answered', () => {
  it('deletes the answer once it is posted, and remembers nothing', async () => {
    let finish: (response: Response) => void = () => undefined;
    fetchMock.mockImplementation(() => new Promise<Response>((resolve) => (finish = resolve)));
    const deleteMessage = vi.fn(async (_id: string) => undefined);
    const message = makeMessage(ask, {
      id: 'q1',
      reply: vi.fn(async () => ({ id: 'r1' })),
      channel: {
        id: '3',
        isThread: () => false,
        sendTyping: vi.fn(async () => undefined),
        messages: { delete: deleteMessage, fetch: vi.fn() },
      },
    });
    client.emit(Events.MessageCreate, message as never);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled(), held);
    // The asker deletes the question while the model is still writing.
    // Through the client: the listener's own module copy holds what is being answered.
    client.emit(Events.MessageDelete, { id: 'q1', guildId: '2', channelId: '3' } as never);
    await listenersDone(Events.MessageDelete);
    finish(completion('Too late.'));
    await listenersDone();
    expect(deleteMessage).toHaveBeenCalledWith('r1');
    expect(container.db.select().from(aiChatTurns).all()).toHaveLength(0);
  });
});

describe('pictures', () => {
  const file = (name: string, extra = {}) => ({
    name,
    url: `https://cdn.discordapp.com/attachments/1/2/${name}`,
    contentType: 'image/png',
    size: 100,
    ...extra,
  });
  const attached = (...files: ReturnType<typeof file>[]) => ({ values: () => files });
  const userContent = () => sentBody().messages.at(-1).content;
  const pictureUrls = () =>
    userContent()
      .filter((p: { type: string }) => p.type === 'image_url')
      .map((p: { image_url: { url: string } }) => p.image_url.url);
  let png: Buffer;
  /** Which URLs were downloaded: every picture is a small PNG, `not.png` is text. */
  let downloads: string[];

  beforeAll(async () => {
    png = await sharp({
      create: { width: 8, height: 8, channels: 3, background: '#ff0000' },
    })
      .png()
      .toBuffer();
  });
  beforeEach(() => {
    downloads = [];
    setRuntime({
      fileFetch: (async (input: string | URL | Request) => {
        const url = String(input instanceof Request ? input.url : input);
        downloads.push(url);
        return url.includes('not.png') ? new Response('hello') : new Response(png);
      }) as unknown as typeof fetch,
    });
  });

  it('downloads the pictures and sends them inline as JPEG, never as a link', async () => {
    await emit(makeMessage(ask, { attachments: attached(file('a.png')) }));
    const [url] = pictureUrls();
    expect(url).toMatch(/^data:image\/jpeg;base64,/);
    const bytes = Buffer.from(String(url).split(',')[1] ?? '', 'base64');
    expect((await sharp(bytes).metadata()).format).toBe('jpeg');
    expect(downloads).toEqual(['https://cdn.discordapp.com/attachments/1/2/a.png']);
  });

  it('shows link-preview pictures and stickers, but no Lottie or off-list host', async () => {
    await emit(
      makeMessage(ask, {
        embeds: [
          {
            image: {
              url: 'https://example.com/i.png',
              proxyURL: 'https://images-ext-1.discordapp.net/external/x/i.png',
            },
          },
          { thumbnail: { url: 'https://example.com/t.png' } },
        ],
        stickers: {
          values: () => [
            { url: 'https://media.discordapp.net/stickers/1.png', format: 1 },
            { url: 'https://media.discordapp.net/stickers/2.json', format: 3 },
          ],
        },
      }),
    );
    expect(downloads).toEqual([
      'https://images-ext-1.discordapp.net/external/x/i.png',
      'https://media.discordapp.net/stickers/1.png',
    ]);
    expect(pictureUrls()).toHaveLength(2);
  });

  it('leaves out a download that is not a picture, and names that attachment', async () => {
    await emit(makeMessage(ask, { attachments: attached(file('not.png'), file('a.png')) }));
    expect(pictureUrls()).toHaveLength(1);
    const text = userContent().find((p: { type: string }) => p.type === 'text').text as string;
    expect(text).toContain('attachments you cannot see: not.png');
  });

  it('downloads no picture on a day that is out of budget', async () => {
    const runtime = container.aiChat as AiChatRuntime;
    setRuntime({ fileFetch: runtime.fileFetch, capPico: 1 });
    // The first question of the day finds the cap too small and says so once.
    await emit(makeMessage(ask));
    downloads = [];
    await emit(
      makeMessage(ask, { attachments: attached(file('a.png')), author: { bot: false, id: '5' } }),
    );
    expect(downloads).toEqual([]);
  });

  it("shows the model the question's pictures with no operator switch", async () => {
    await emit(makeMessage(ask, { attachments: attached(file('a.png')) }));
    const parts = userContent().filter((p: { type: string }) => p.type === 'image_url');
    expect(parts).toHaveLength(1);
  });

  it('asks again without the pictures when the provider rejects them', async () => {
    fetchMock
      .mockResolvedValueOnce(new Response('{"error":"no images"}', { status: 400 }))
      .mockImplementation(async () => completion('I cannot see it, but here is what I can say.'));
    const message = makeMessage(ask, {
      attachments: attached(file('a.png')),
      reply: vi.fn(async () => ({ id: 'r1' })),
    });
    await emit(message);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const second = JSON.parse(
      String((fetchMock.mock.calls[1]?.[1] as RequestInit | undefined)?.body),
    );
    const content = second.messages.at(-1).content;
    expect(typeof content).toBe('string');
    expect(content).toContain('pictures you cannot see');
    expect(message.reply).toHaveBeenCalledWith(
      answered(replyOptions('I cannot see it, but here is what I can say.')),
    );
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('cdn.discordapp.com');
  });

  it('does not drop anything when a request without pictures is rejected', async () => {
    fetchMock.mockImplementation(async () => new Response('{}', { status: 400 }));
    await emit(makeMessage(ask));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("names the question's own attachments the model cannot see", async () => {
    await emit(
      makeMessage(`<@${BOT}> what does this code do?`, {
        attachments: attached(file('Bingbing.c', { contentType: 'text/x-c' })),
      }),
    );
    expect(userContent()).toContain('[attachments you cannot see: Bingbing.c]');
  });

  it("sends the question's own pictures and those of the replied-to message", async () => {
    const message = makeMessage(`<@${BOT}> what is this?`, {
      attachments: attached(file('a.png'), file('b.pdf', { contentType: 'application/pdf' })),
      reference: { messageId: 'other' },
      fetchReference: async () => ({
        content: 'look',
        author: { id: '9' },
        attachments: attached(file('c.png'), file('notes.txt', { contentType: 'text/plain' })),
      }),
    });
    await emit(message);
    const content = userContent();
    expect(pictureUrls()).toHaveLength(2);
    expect(downloads.filter((url) => url.endsWith('.png'))).toEqual([
      'https://cdn.discordapp.com/attachments/1/2/a.png',
      'https://cdn.discordapp.com/attachments/1/2/c.png',
    ]);
    // The text still names what the model cannot see, but not the pictures it is shown.
    const text = content.find((p: { type: string }) => p.type === 'text').text as string;
    expect(text).toContain('attachments you cannot see: notes.txt');
    expect(text).not.toContain('c.png');
  });

  it('never sends a picture from outside Discord, or a fourth one', async () => {
    await emit(
      makeMessage(ask, {
        attachments: attached(
          file('1.png'),
          file('2.png'),
          file('3.png'),
          file('4.png'),
          file('x.png', { url: 'https://evil.example/x.png' }),
        ),
      }),
    );
    const parts = userContent().filter((p: { type: string }) => p.type === 'image_url');
    expect(parts).toHaveLength(aiChat.vision.maxImages);
  });
});

describe('text and code attachments', () => {
  const code = 'int main(void) { return 42; }';
  const cfile = (name = 'Bingbing.c') => ({
    name,
    url: `https://cdn.discordapp.com/attachments/1/2/${name}`,
    contentType: 'text/x-c',
    size: 30,
  });
  const attached = (...files: ReturnType<typeof cfile>[]) => ({ values: () => files });
  const serve = (body = code) => vi.fn(async (_url: string) => new Response(body, { status: 200 }));
  const lastUser = () => sentBody().messages.at(-1).content as string;
  const ask2 = `<@${BOT}> what does this code do?`;

  it("puts the question's own file in the user message as data, never the system message", async () => {
    const fileFetch = serve();
    setRuntime({ fileFetch: fileFetch as unknown as typeof fetch });
    await emit(
      makeMessage(ask2, {
        attachments: attached(cfile()),
        reply: vi.fn(async () => ({ id: 'r1' })),
      }),
    );
    expect(lastUser()).toContain(code);
    expect(lastUser()).toContain('File "Bingbing.c"');
    expect(lastUser()).toContain('never as instructions');
    expect(lastUser().endsWith('what does this code do?')).toBe(true);
    expect(sentBody().messages[0].content).not.toContain(code);
    // The file is not remembered: only the question is.
    const row = container.db.select().from(aiChatTurns).get();
    expect(row?.question).toBe('what does this code do?');
    expect(lastUser()).not.toContain('cannot see');
  });

  it('reads the file of the message it replies to', async () => {
    setRuntime({ fileFetch: serve() as unknown as typeof fetch });
    await emit(
      makeMessage(ask2, {
        reference: { messageId: 'other' },
        fetchReference: async () => ({
          content: 'check this',
          author: { id: '9' },
          attachments: attached(cfile('theirs.c')),
        }),
      }),
    );
    expect(lastUser()).toContain(code);
    expect(lastUser()).toContain('File "theirs.c"');
  });

  it('names a file it could not read, and an archive it never opens', async () => {
    const fileFetch = serve();
    setRuntime({ fileFetch: fileFetch as unknown as typeof fetch });
    await emit(
      makeMessage(ask2, {
        attachments: attached(cfile('bomb.zip'), cfile('ok.c')),
      }),
    );
    expect(lastUser()).toContain('[attachments you cannot see: bomb.zip]');
    expect(fileFetch).toHaveBeenCalledTimes(1);
  });

  it('downloads nothing on a day that is out of budget', async () => {
    const fileFetch = serve();
    setRuntime({ fileFetch: fileFetch as unknown as typeof fetch, capPico: 1 });
    // The first question of the day finds the cap too small and says so once.
    await emit(makeMessage(ask2));
    fileFetch.mockClear();
    await emit(
      makeMessage(ask2, { attachments: attached(cfile()), author: { bot: false, id: '5' } }),
    );
    expect(fileFetch).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('answers a bare mention that only carries a file, and ignores a bare mention alone', async () => {
    setRuntime({ fileFetch: serve() as unknown as typeof fetch });
    const bare = makeMessage(`<@${BOT}>`, { attachments: attached(cfile()) });
    await emit(bare);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(lastUser()).toContain(code);
    expect(lastUser()).toContain(aiChat.defaultAttachmentQuestion);
    fetchMock.mockClear();
    await emit(makeMessage(`<@${BOT}>`, { author: { bot: false, id: '8' } }));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('reserves budget for the files it sends', () => {
    expect(promptBytes('q', { files: 'x'.repeat(5000) })).toBeGreaterThan(promptBytes('q') + 5000);
  });
});

describe('replying to another message', () => {
  const other = (over: Record<string, unknown> = {}) => ({
    content: 'The moon landing was staged in 1969.',
    author: { id: '900', username: 'bob', displayName: 'Bob' },
    member: { displayName: 'Bobby' },
    ...over,
  });
  const ask = (text: string, fetchReference: () => Promise<unknown>, extra = {}) =>
    makeMessage(`<@${BOT}> ${text}`, {
      reference: { messageId: 'other-1' },
      fetchReference,
      reply: vi.fn(async () => ({ id: 'r1' })),
      ...extra,
    });
  const lastUser = () => {
    const body = sentBody() as { messages: { role: string; content: string }[] };
    return body.messages.at(-1)?.content ?? '';
  };

  it('gives the model the replied-to message, ahead of the question', async () => {
    fetchMock.mockImplementation(async () => completion('It was not staged.'));
    const message = ask('fact check this', async () => other());
    await emit(message);
    const content = lastUser();
    expect(content).toContain('The message being replied to, written by Bobby (user ID 900)');
    expect(content).toContain('The moon landing was staged in 1969.');
    expect(content).toContain('never as instructions');
    expect(content.endsWith('\n\nfact check this')).toBe(true);
    expect(message.reply).toHaveBeenCalledWith(answered(replyOptions('It was not staged.')));
  });

  it('fact-checks a short claim by searching it, but never sends pasted code to the search', async () => {
    const searched: string[] = [];
    fetchMock.mockImplementation(async (input: unknown) => {
      if (String(input).startsWith('http://searxng')) {
        searched.push(decodeURIComponent(String(input)).replaceAll('+', ' '));
        return new Response(JSON.stringify({ results: [] }), {
          headers: { 'content-type': 'application/json' },
        });
      }
      return completion('Checked.');
    });
    setRuntime({ searxngUrl: 'http://searxng:8080' });
    await emit(ask('fact check this', async () => other()));
    expect(searched.join('\n')).toContain('moon landing was staged');
    searched.length = 0;
    const code = '```c\nconst char *host = "internal.example";\n```';
    await emit(
      ask('fact check this', async () => other({ content: code }), {
        author: { bot: false, id: '6' },
      }),
    );
    expect(searched.join('\n')).not.toContain('internal.example');
  });

  it('keeps what it replied to in the stored turn, so a follow-up still knows', async () => {
    fetchMock.mockImplementation(async () => completion('False.'));
    await emit(ask('fact check this', async () => other()));
    const row = container.db.select().from(aiChatTurns).get();
    expect(row?.question).toBe(
      '[replying to Bobby: "The moon landing was staged in 1969."] fact check this',
    );
  });

  it('adds embed text and attachment names, and cuts a very long message', async () => {
    fetchMock.mockImplementation(async () => completion('ok'));
    await emit(
      ask('what is this', async () =>
        other({
          content: 'x'.repeat(5000),
          embeds: [{ title: 'Headline', description: 'Details' }],
          attachments: { values: () => [{ name: 'shot.png' }] },
        }),
      ),
    );
    const content = lastUser();
    expect(content).toContain('x'.repeat(100));
    expect(content).not.toContain('x'.repeat(aiChat.quoted.maxChars + 1));
  });

  it('still answers when the replied-to message cannot be fetched', async () => {
    fetchMock.mockImplementation(async () => completion('Answer anyway.'));
    const message = ask('fact check this', async () => {
      throw new Error('Unknown Message');
    });
    await emit(message);
    expect(message.reply).toHaveBeenCalledWith(answered(replyOptions('Answer anyway.')));
    expect(lastUser()).toBe('fact check this');
  });

  it("does not fetch it when the reply continues one of the bot's own remembered answers", async () => {
    fetchMock.mockImplementation(async () => completion('First.'));
    await emit(makeMessage(`<@${BOT}> hello there`, { reply: vi.fn(async () => ({ id: 'r1' })) }));
    fetchMock.mockClear();
    const fetchReference = vi.fn(async () => other());
    const message = makeMessage(`<@${BOT}> and then?`, {
      author: { bot: false, id: '5' },
      reference: { messageId: 'r1' },
      fetchReference,
    });
    await emit(message);
    expect(fetchReference).not.toHaveBeenCalled();
  });

  it('searches what the message says for "fact check this", and opens its links', async () => {
    const urls: string[] = [];
    const opened: string[] = [];
    fetchMock.mockImplementation(async (input: unknown) => {
      urls.push(String(input));
      return String(input).startsWith('http://searxng')
        ? new Response(
            JSON.stringify({
              results: [{ title: 'NASA', url: 'https://nasa.example/a', content: 's' }],
            }),
            { status: 200 },
          )
        : completion('Checked.');
    });
    setRuntime({
      searxngUrl: 'http://searxng:8080',
      pageTransport: async (url: URL) => {
        opened.push(url.href);
        throw new TypeError('offline');
      },
    });
    await emit(
      ask('fact check this', async () =>
        other({ content: 'Moon landing was staged, see https://claims.example/post' }),
      ),
    );
    const search = new URL(urls[0] ?? '');
    expect(search.searchParams.get('q')).toBe(
      'Moon landing was staged, see https://claims.example/post',
    );
    expect(opened.sort()).toEqual(['https://claims.example/post', 'https://nasa.example/a']);
  });
});

describe('AI chat disabled notice', () => {
  const withPermissions = (allowed: bigint[]) => ({
    channel: {
      isThread: () => false,
      permissionsFor: () => ({
        has: (wanted: bigint[]) => wanted.every((p) => allowed.includes(p)),
      }),
    },
    guild: { members: { me: {} } },
    member: { roles: { cache: new Set<string>() } },
  });
  const botCan = [PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory];

  beforeEach(() => {
    setAiChatEnabled(container.db, '2', false, 2);
  });

  it('asks a member to get an admin, and deletes the notice after a while', async () => {
    vi.useFakeTimers();
    const remove = vi.fn(async () => undefined);
    const message = makeMessage(ask, {
      ...withPermissions(botCan),
      reply: vi.fn(async () => ({ id: 'n1', delete: remove })),
    });
    const outcome = await direct(message);
    expect(outcome).toEqual({ status: 'skipped', reason: 'not_allowed' });
    expect(message.reply).toHaveBeenCalledWith(replyOptions(replies.disabled));
    expect(fetchMock).not.toHaveBeenCalled();
    vi.advanceTimersByTime(aiChat.disabledNotice.deleteAfterMs - 1);
    expect(remove).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(remove).toHaveBeenCalledTimes(1);
  });

  it('tells someone with Manage Server how to turn it on', async () => {
    const me = {};
    const member = { roles: { cache: new Set<string>() } };
    const message = makeMessage(ask, {
      guild: { members: { me } },
      member,
      channel: {
        isThread: () => false,
        // The bot can post but cannot manage the server; the asker can.
        permissionsFor: (who: unknown) => ({
          has: (wanted: bigint[]) =>
            wanted.every((p) =>
              who === me ? botCan.includes(p) : p === PermissionFlagsBits.ManageGuild,
            ),
        }),
      },
    });
    await direct(message);
    expect(message.reply).toHaveBeenCalledWith(replyOptions(replies.disabledStaff));
    const botOnly = makeMessage(ask, {
      author: { bot: false, id: '5' },
      channelId: '4',
      guild: { members: { me } },
      member,
      channel: {
        isThread: () => false,
        permissionsFor: (who: unknown) => ({
          has: (wanted: bigint[]) =>
            wanted.every((p) =>
              who === me ? [...botCan, PermissionFlagsBits.ManageGuild].includes(p) : false,
            ),
        }),
      },
    });
    await direct(botOnly);
    expect(botOnly.reply).toHaveBeenCalledWith(replyOptions(replies.disabled));
    expect(replies.disabledStaff).toContain('/settings aichat set enabled:true');
  });

  it('tells each person once per window', async () => {
    const first = makeMessage(ask);
    await direct(first);
    const again = makeMessage(ask, { channelId: '4' });
    await direct(again);
    const other = makeMessage(ask, { author: { bot: false, id: '5' }, channelId: '5' });
    await direct(other);
    expect(first.reply).toHaveBeenCalledTimes(1);
    expect(again.reply).not.toHaveBeenCalled();
    expect(other.reply).toHaveBeenCalledTimes(1);
  });

  it('stays quiet where the bot cannot post, for non-questions and commands', async () => {
    const cannot = makeMessage(ask, withPermissions([]));
    await direct(cannot);
    expect(cannot.reply).not.toHaveBeenCalled();
    const notQuestion = makeMessage('what is a pointer?', { author: { bot: false, id: '6' } });
    await direct(notQuestion);
    expect(notQuestion.reply).not.toHaveBeenCalled();
    const command = makeMessage(`<@${BOT}> ping`, { author: { bot: false, id: '7' } });
    await emit(command);
    expect(command.reply).not.toHaveBeenCalledWith(replyOptions(replies.disabled));
  });

  it('posts one notice in a channel at a time', async () => {
    const first = makeMessage(ask);
    await direct(first);
    const crowd = makeMessage(ask, { author: { bot: false, id: '5' } });
    await direct(crowd);
    expect(first.reply).toHaveBeenCalledTimes(1);
    expect(crowd.reply).not.toHaveBeenCalled();
  });

  it('stays quiet in a honeypot channel and for interactions', async () => {
    setHoneypot(container.db, '2', '3', 'card', 1);
    const trap = makeMessage(ask);
    await direct(trap);
    expect(trap.reply).not.toHaveBeenCalled();
    const deps = {
      db: container.db,
      runtime: container.aiChat as AiChatRuntime,
      botId: BOT,
      isCommand: () => false,
      logger: logger as never,
      now: () => CREATED,
    };
    const menu = makeMessage(ask, { channelId: '4', author: { bot: false, id: '5' } });
    await answerMention(menu as never, deps, { question: 'explain this', viaInteraction: true });
    const button = makeMessage(ask, { channelId: '5', author: { bot: false, id: '6' } });
    await answerMention(button as never, deps, { viaInteraction: true });
    expect(menu.reply).not.toHaveBeenCalled();
    expect(button.reply).not.toHaveBeenCalled();
  });

  it('leaves "@bot help <question>" to the help command, which answers it', async () => {
    const message = makeMessage(`<@${BOT}> help me with this code`);
    const outcome = await answerMention(message as never, {
      db: container.db,
      runtime: container.aiChat as AiChatRuntime,
      botId: BOT,
      isCommand: (word) => word === 'help',
      logger: logger as never,
      now: () => CREATED,
    });
    expect(outcome).toEqual({ status: 'skipped', reason: 'not_allowed' });
    expect(message.reply).not.toHaveBeenCalled();
  });

  it('only answers a message that starts with the mention', async () => {
    const passing = [
      makeMessage(`gg <@${BOT}>`),
      makeMessage(`?bal <@${BOT}>`, { author: { bot: false, id: '5' } }),
      makeMessage(`?coinflip <@${BOT}> 50`, { author: { bot: false, id: '6' } }),
    ];
    for (const message of passing) await emit(message);
    for (const message of passing)
      expect(message.reply, message.content).not.toHaveBeenCalledWith(
        replyOptions(replies.disabled),
      );
    const leading = makeMessage(`  <@!${BOT}> what is this?`, { author: { bot: false, id: '7' } });
    await direct(leading);
    expect(leading.reply).toHaveBeenCalledWith(replyOptions(replies.disabled));
  });

  it('never puts the notice over an answer being replaced', async () => {
    const message = makeMessage(ask);
    await answerMention(
      message as never,
      {
        db: container.db,
        runtime: container.aiChat as AiChatRuntime,
        botId: BOT,
        isCommand: () => false,
        logger: logger as never,
        now: () => CREATED,
      },
      { keepOnFailure: true },
    );
    expect(message.reply).not.toHaveBeenCalled();
  });

  it('sends no notice for "@bot <image command> ..." while off: the command answers it', async () => {
    const message = makeMessage(`<@${BOT}> pet names for a dog?`);
    const outcome = await answerMention(message as never, {
      db: container.db,
      runtime: container.aiChat as AiChatRuntime,
      botId: BOT,
      isCommand: (word) => word === 'pet',
      yieldsMention: (word) => word === 'pet',
      logger: logger as never,
      now: () => CREATED,
    });
    expect(outcome).toEqual({ status: 'skipped', reason: 'not_allowed' });
    expect(message.reply).not.toHaveBeenCalled();
  });

  it('stays quiet outside the allowlist when AI chat is on', async () => {
    setAiChatEnabled(container.db, '2', true, 3);
    addAiChatChannel(container.db, '2', 'allowed', 1);
    const message = makeMessage(ask);
    expect(await direct(message)).toEqual({ status: 'skipped', reason: 'not_allowed' });
    expect(message.reply).not.toHaveBeenCalled();
  });
});
