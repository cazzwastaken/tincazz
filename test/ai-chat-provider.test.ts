import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import {
  aiChat,
  askModel,
  buildRequestBody,
  chatUrl,
  cleanAnswer,
  promptBytes,
  systemPrompt,
} from '../src/features/ai-chat/index.js';

const ok = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const completion = (
  content: string | null,
  usage: unknown = { prompt_tokens: 50, completion_tokens: 20 },
) => ({
  choices: [{ message: { role: 'assistant', content } }],
  usage,
});

const ask = (fetchImpl: unknown, extra: Record<string, unknown> = {}) =>
  askModel({
    fetch: fetchImpl as typeof fetch,
    apiKey: 'sk-test',
    model: 'm',
    question: 'hi',
    ...extra,
  });

describe('buildRequestBody', () => {
  it('sends the system prompt and the question as text, with the caps', () => {
    expect(buildRequestBody('m', 'what is a pointer?')).toEqual({
      model: 'm',
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: 'what is a pointer?' },
      ],
      max_tokens: 1500,
      stream: false,
    });
  });

  it('puts the scene in the system message, and search results with the question as data', () => {
    const body = buildRequestBody('m', 'q', {
      scene: 'Where: the server "s".',
      search: 'Web results:\n[1] x',
      history: [{ question: 'a', answer: 'b' }],
    });
    expect(body.messages).toEqual([
      {
        role: 'system',
        content: `${systemPrompt}\n\nWhere: the server "s".`,
      },
      { role: 'user', content: 'a' },
      { role: 'assistant', content: 'b' },
      { role: 'user', content: 'Web results:\n[1] x\n\nq' },
    ]);
    const scene = 'Where: the server "s".';
    const search = 'Web results:\n[1] x';
    expect(promptBytes('q', { scene, search })).toBe(
      Buffer.byteLength(systemPrompt) + scene.length + search.length + 1 + 2 * 8,
    );
    expect(promptBytes('q', { history: [{ question: 'a', answer: 'b' }] })).toBe(
      Buffer.byteLength(systemPrompt) + 1 + 2 + 4 * 8,
    );
  });

  it('sends no reasoning field, no history and no image input', () => {
    const body = JSON.stringify(buildRequestBody('m', 'x'));
    expect(body).not.toMatch(/reason|image|history/i);
  });

  it('names the limits and the direct tone in the system prompt', () => {
    for (const word of [
      'Tincazz',
      'uncensored',
      'slurs',
      'minors',
      'harassment',
      'self-harm',
      'Be direct',
      'ransomware',
      'do not actually know',
    ]) {
      expect(systemPrompt).toContain(word);
    }
  });

  it('counts the bytes of the prompt in UTF-8', () => {
    expect(promptBytes('😀')).toBe(Buffer.byteLength(systemPrompt) + 4 + 2 * 8);
  });
});

describe('askModel', () => {
  it('posts to the chat completions url with the key and reads the answer and usage', async () => {
    const fetchMock = vi.fn(async () =>
      ok(
        completion('A pointer holds an address.', {
          prompt_tokens: 100,
          completion_tokens: 12,
          prompt_tokens_details: { cached_tokens: 40 },
        }),
      ),
    );
    const result = await ask(fetchMock);
    expect(result).toEqual({
      kind: 'answer',
      text: 'A pointer holds an address.',
      usage: { promptTokens: 100, completionTokens: 12, cachedTokens: 40 },
    });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(chatUrl);
    expect(url).toBe('https://api.refuseless.com/v1/chat/completions');
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer sk-test');
    expect(JSON.parse(init.body as string)).toEqual(buildRequestBody('m', 'hi'));
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('reports a provider error as http with only the status', async () => {
    for (const status of [401, 402, 429, 500, 503]) {
      const result = await ask(async () => new Response('secret body sk-test', { status }));
      expect(result).toEqual({ kind: 'http', status });
    }
  });

  it('treats a Cloudflare block page as an http error', async () => {
    const result = await ask(async () => new Response('<html>blocked</html>', { status: 403 }));
    expect(result).toEqual({ kind: 'http', status: 403 });
  });

  it('calls a 200 that is not JSON, or has the wrong shape, invalid', async () => {
    expect(await ask(async () => new Response('<html>hi</html>', { status: 200 }))).toEqual({
      kind: 'invalid',
    });
    expect(await ask(async () => ok({ choices: [] }))).toEqual({ kind: 'invalid' });
    expect(await ask(async () => ok({ nope: true }))).toEqual({ kind: 'invalid' });
    expect(
      await ask(async () => ok(completion('x', { prompt_tokens: -1, completion_tokens: 2 }))),
    ).toEqual({ kind: 'invalid' });
  });

  it('keeps an answer that has no usage block, with usage undefined', async () => {
    expect(await ask(async () => ok({ choices: [{ message: { content: 'yo' } }] }))).toEqual({
      kind: 'answer',
      text: 'yo',
      usage: undefined,
    });
  });

  it('reads cached tokens from either place', async () => {
    const result = await ask(async () =>
      ok(completion('x', { prompt_tokens: 9, completion_tokens: 1, cached_tokens: 3 })),
    );
    expect(result).toMatchObject({ usage: { cachedTokens: 3 } });
  });

  it('is empty, but billed, when only reasoning came back', async () => {
    const result = await ask(async () => ok(completion('<think>hmm</think>')));
    expect(result).toEqual({
      kind: 'empty',
      usage: { promptTokens: 50, completionTokens: 20, cachedTokens: 0 },
    });
    expect(await ask(async () => ok(completion(null)))).toMatchObject({ kind: 'empty' });
  });

  it('reports a timeout and a network failure', async () => {
    const timeout = Object.assign(new Error('t'), { name: 'TimeoutError' });
    expect(await ask(async () => Promise.reject(timeout))).toEqual({ kind: 'timeout' });
    expect(await ask(async () => Promise.reject(new TypeError('fetch failed')))).toEqual({
      kind: 'network',
    });
  });

  it('aborts a request that outlives the timeout', async () => {
    const hang = (_url: string, init: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(init.signal?.reason));
      });
    expect(await ask(hang, { timeoutMs: 20 })).toEqual({ kind: 'timeout' });
    expect(aiChat.timeoutMs).toBe(35_000);
  });
});

describe('cleanAnswer', () => {
  it('removes reasoning blocks', () => {
    expect(cleanAnswer('<think>plan\nmore</think>\n\nHello there')).toBe('Hello there');
    expect(cleanAnswer('Hi <think>x</think>there')).toBe('Hi there');
  });

  it('drops everything after an unclosed reasoning block', () => {
    expect(cleanAnswer('Hi <think>never ends')).toBe('Hi');
    expect(cleanAnswer('<think>never ends')).toBe('');
  });

  it('cuts a long answer to the Discord limit', () => {
    const out = cleanAnswer('😀'.repeat(5000));
    expect(Array.from(out)).toHaveLength(aiChat.maxReplyChars);
    expect(out.endsWith('…')).toBe(true);
  });

  it('never returns more than the limit or an untrimmed string (property)', () => {
    fc.assert(
      fc.property(fc.string({ unit: 'binary', maxLength: 3000 }), (s) => {
        const out = cleanAnswer(s);
        expect(Array.from(out).length).toBeLessThanOrEqual(aiChat.maxReplyChars);
        expect(out).not.toMatch(/<think>[\s\S]*<\/think>/i);
      }),
    );
  });
});
