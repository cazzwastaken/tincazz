import * as fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import {
  aiChat,
  askModel,
  createProgress,
  readStream,
  replyOptions,
  visibleProgress,
} from '../src/features/ai-chat/index.js';

const encoder = new TextEncoder();

/** A body that delivers these byte pieces one read at a time. */
function body(...pieces: (string | Uint8Array)[]): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      for (const piece of pieces)
        controller.enqueue(typeof piece === 'string' ? encoder.encode(piece) : piece);
      controller.close();
    },
  });
}

const event = (chunk: unknown) => `data: ${JSON.stringify(chunk)}\n\n`;
const delta = (content: string, finish: string | null = null) =>
  event({ choices: [{ delta: { content }, finish_reason: finish }] });
const usage = event({ choices: [], usage: { prompt_tokens: 7, completion_tokens: 3 } });

describe('readStream', () => {
  it('joins the deltas, reads the finish reason and the usage of the last chunk', async () => {
    const seen: string[] = [];
    const parsed = await readStream(
      body(delta('Hel'), delta('lo', 'stop'), usage, 'data: [DONE]\n\n'),
      (text) => seen.push(text),
    );
    expect(parsed).toEqual({
      content: 'Hello',
      truncated: false,
      finishReason: 'stop',
      usage: { promptTokens: 7, completionTokens: 3, cachedTokens: 0 },
    });
    expect(seen).toEqual(['Hel', 'Hello']);
  });

  it('survives lines and characters split across reads', async () => {
    const text = delta('héllo 😀', 'length');
    const bytes = encoder.encode(text);
    // Split inside the emoji's four bytes and in the middle of the line.
    const cut = bytes.length - 12;
    const parsed = await readStream(body(bytes.slice(0, cut), bytes.slice(cut)));
    expect(parsed).toMatchObject({ content: 'héllo 😀', truncated: true, usage: undefined });
  });

  it('skips lines that are not JSON, and reads a last line without a newline', async () => {
    const parsed = await readStream(
      body(': keep-alive\n', 'data: {oops\n', delta('ok', 'stop').trim()),
    );
    expect(parsed?.content).toBe('ok');
  });

  it('is not a completion when cut off before [DONE] or a finish reason', async () => {
    expect(await readStream(body(delta('half an ans')))).toBeUndefined();
    expect((await readStream(body(delta('whole'), 'data: [DONE]\n')))?.content).toBe('whole');
  });

  it('reads a full-length answer streamed one token per chunk', async () => {
    // About 300 bytes of JSON per token, over the whole token cap.
    const chunk = event({
      id: 'chatcmpl-0123456789abcdef',
      object: 'chat.completion.chunk',
      created: 1_700_000_000,
      model: 'some-provider/some-model-name',
      choices: [{ index: 0, delta: { content: 'tok ' }, finish_reason: null }],
    });
    const pieces = Array.from({ length: aiChat.maxTokens }, () => chunk);
    const parsed = await readStream(body(...pieces, delta('', 'stop')));
    expect(parsed?.content.length).toBe(aiChat.maxTokens * 4);
  });

  it('is not a completion on an error event, on nothing at all, or past the byte cap', async () => {
    expect(await readStream(body(delta('a'), event({ error: { code: 'x' } })))).toBeUndefined();
    expect(await readStream(body(': nothing\n'))).toBeUndefined();
    expect(await readStream(body(delta('a'.repeat(100))), undefined, 50)).toBeUndefined();
  });

  it('never throws on arbitrary bytes (property)', async () => {
    await fc.assert(
      fc.property(fc.array(fc.uint8Array({ maxLength: 64 }), { maxLength: 8 }), async (parts) => {
        await readStream(body(...parts));
      }),
    );
  });
});

describe('visibleProgress', () => {
  const long = 'A pointer holds the address of another value in memory.';

  it('shows the answer, never the reasoning, even a tag cut in half', () => {
    expect(visibleProgress(`<think>hmm</think>${long}`)).toBe(long);
    expect(visibleProgress(`<think>still thinking ${long}`)).toBeUndefined();
    expect(visibleProgress(`${long}<thi`)).toBe(long);
    expect(visibleProgress('short')).toBeUndefined();
  });

  it('never shows a search request, or what could still become one', () => {
    for (const text of ['S', 'SEA', 'search', '`SEARCH: rust 2024 edition release date`']) {
      expect(visibleProgress(text), text).toBeUndefined();
    }
  });

  it('shows only the body of an EMBED answer', () => {
    expect(visibleProgress('EMBED: Title')).toBeUndefined();
    expect(visibleProgress(`EMBED: Title\n${long}`)).toBe(long);
    expect(visibleProgress('EMBE')).toBeUndefined();
  });

  it('fits a Discord message with the cursor (property)', async () => {
    await fc.assert(
      fc.property(fc.string({ maxLength: 5000 }), (raw) => {
        const text = visibleProgress(raw);
        if (text === undefined) return;
        expect(Array.from(`${text} ${aiChat.stream.cursor}`).length).toBeLessThanOrEqual(
          aiChat.maxReplyChars,
        );
        expect(text.toLowerCase()).not.toContain('<think>');
        expect(/^[`"'\s]*search\s*:/i.test(text)).toBe(false);
      }),
    );
  });
});

describe('createProgress', () => {
  const long = (n: number) => `${'word '.repeat(10)}${n}`;

  it('posts once there is text, throttles edits, then puts the finished answer in place', async () => {
    let clock = 0;
    const posted = { id: 'r1' };
    const post = vi.fn(async (_o: unknown) => posted);
    const edit = vi.fn(async (_p: unknown, _o: unknown) => ({}));
    const progress = createProgress({ post, edit, now: () => clock });
    progress.show('hi');
    expect(post).not.toHaveBeenCalled();
    progress.show(long(1));
    await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    clock += 100;
    progress.show(long(2));
    clock += aiChat.stream.editMs;
    progress.show(long(3));
    await vi.waitFor(() => expect(edit).toHaveBeenCalledTimes(1));
    expect(JSON.stringify(edit.mock.calls[0]?.[1])).toContain(long(3));
    const final = replyOptions('Done.');
    expect(await progress.finish(final)).toEqual({ posted: true, id: 'r1' });
    expect(edit.mock.calls.at(-1)).toEqual([posted, final]);
    // Nothing is shown after the answer is finished.
    progress.show(long(4));
    await Promise.resolve();
    expect(edit).toHaveBeenCalledTimes(2);
  });

  it('posts nothing for an answer that never showed, and reports a failed final edit', async () => {
    const quiet = createProgress({ post: vi.fn(), edit: vi.fn() });
    expect(await quiet.finish({} as never)).toEqual({ posted: false });
    const failingPost = vi.fn(async (_o: unknown) => ({ id: 'r1' }));
    const failing = createProgress({
      post: failingPost,
      edit: async () => {
        throw new Error('Unknown Message');
      },
    });
    failing.show(long(1));
    await vi.waitFor(() => expect(failingPost).toHaveBeenCalled());
    expect(await failing.finish({} as never)).toEqual({ posted: true, id: undefined });
  });

  it('waits for a post still in flight, so a short answer is never posted twice', async () => {
    let land: (value: { id: string }) => void = () => undefined;
    const post = vi.fn(() => new Promise<{ id: string }>((resolve) => (land = resolve)));
    const edit = vi.fn(async (_p: unknown, _o: unknown) => ({}));
    const progress = createProgress({ post, edit, now: () => 0 });
    progress.show(long(1));
    await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    const finishing = progress.finish(replyOptions('Done.'));
    land({ id: 'r1' });
    expect(await finishing).toEqual({ posted: true, id: 'r1' });
    expect(edit).toHaveBeenCalledTimes(1);
  });

  it('queues no backlog of edits behind a slow post', async () => {
    let clock = 0;
    let land: (value: { id: string }) => void = () => undefined;
    const post = vi.fn(() => new Promise<{ id: string }>((resolve) => (land = resolve)));
    const edit = vi.fn(async (_p: unknown, _o: unknown) => ({}));
    const progress = createProgress({ post, edit, now: () => clock });
    progress.show(long(1));
    await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    for (let n = 2; n < 30; n++) {
      clock += aiChat.stream.editMs;
      progress.show(long(n));
    }
    land({ id: 'r1' });
    await progress.finish(replyOptions('Done.'));
    // The post, then only the final answer: no backlog of edits queued behind the slow post.
    expect(post).toHaveBeenCalledTimes(1);
    expect(edit).toHaveBeenCalledTimes(1);
  });
});

describe('createProgress on a long stream', () => {
  /** Streams `count` pieces, `msPerPiece` apart, each arriving on its own turn. */
  async function stream(count: number, msPerPiece: number, piece: (i: number) => string) {
    let clock = 0;
    const shown: string[] = [];
    const io = async (options: unknown) => {
      shown.push(JSON.stringify(options));
      return { id: 'r1' };
    };
    const progress = createProgress({
      post: io,
      edit: (_posted, options) => io(options),
      now: () => clock,
    });
    let raw = '';
    for (let i = 0; i < count; i++) {
      raw += piece(i);
      clock += msPerPiece;
      progress.show(raw);
      await new Promise((resolve) => setImmediate(resolve));
    }
    return shown;
  }

  it('shows the answer soon after long reasoning ends', async () => {
    const pieces = ['<think>', ...Array.from({ length: 500 }, () => 'hmm '), '</think>'];
    const words = Array.from({ length: 200 }, (_, i) => `w${i} `);
    const all = [...pieces, ...words];
    const shown = await stream(all.length, 20, (i) => all[i] ?? '');
    // 200 words at 20 ms each are 4 seconds: about one step per `editMs`, the newest text last.
    const steps = Math.floor((words.length * 20) / aiChat.stream.editMs);
    expect(shown.length).toBeGreaterThanOrEqual(steps);
    expect(shown.length).toBeLessThanOrEqual(steps + 1);
    expect(shown.at(-1)).toContain('w120 ');
    expect(shown.join()).not.toContain('hmm');
  });

  it('does not read the whole text again for every token', async () => {
    // Reading every delta of this stream took over 30 seconds.
    const tag = ['<', 'think', '>'];
    const started = performance.now();
    expect(await stream(aiChat.maxTokens, 10, (i) => tag[i % 3] ?? '')).toEqual([]);
    expect(performance.now() - started).toBeLessThan(4000);
  });
});

describe('askModel with streaming', () => {
  const sse = (...events: string[]) =>
    new Response(events.join(''), { headers: { 'content-type': 'text/event-stream' } });
  const json = (content: string) =>
    new Response(
      JSON.stringify({
        choices: [{ message: { content } }],
        usage: { prompt_tokens: 1, completion_tokens: 1 },
      }),
      { headers: { 'content-type': 'application/json' } },
    );
  const ask = (fetchImpl: typeof fetch, diag = {}) =>
    askModel({
      fetch: fetchImpl,
      apiKey: 'k',
      model: 'm',
      question: 'q',
      stream: true,
      onText: () => undefined,
      diag,
    });

  it('asks for a stream with usage, and reads it', async () => {
    const fetchImpl = vi.fn(async () => sse(delta('Hi there'), usage, 'data: [DONE]\n'));
    const result = await ask(fetchImpl as unknown as typeof fetch);
    expect(result).toMatchObject({ kind: 'answer', text: 'Hi there', usage: { promptTokens: 7 } });
    const init = (fetchImpl.mock.calls[0] as unknown[] | undefined)?.[1] as RequestInit | undefined;
    const sent = JSON.parse(String(init?.body));
    expect(sent).toMatchObject({ stream: true, stream_options: { include_usage: true } });
  });

  it('reads a plain JSON answer to a stream request, and flags a stream without usage', async () => {
    expect(await ask((async () => json('plain')) as unknown as typeof fetch)).toMatchObject({
      kind: 'answer',
      text: 'plain',
    });
    const diag: { streamWithoutUsage?: boolean } = {};
    await ask((async () => sse(delta('no usage here', 'stop'))) as unknown as typeof fetch, diag);
    expect(diag.streamWithoutUsage).toBe(true);
  });

  it('asks again without streaming when the stream fields are refused', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(new Response('{}', { status: 400 }))
      .mockResolvedValueOnce(json('fine'));
    const diag: { streamRefused?: boolean } = {};
    expect(await ask(fetchImpl as unknown as typeof fetch, diag)).toMatchObject({ text: 'fine' });
    expect(diag.streamRefused).toBe(true);
    const second = JSON.parse(
      String((fetchImpl.mock.calls[1]?.[1] as RequestInit | undefined)?.body),
    );
    expect(second.stream).toBe(false);
    expect(second).not.toHaveProperty('stream_options');
  });

  it('reports a refusal that is not about streaming as before', async () => {
    const fetchImpl = vi.fn(async () => new Response('{}', { status: 400 }));
    const diag: { streamRefused?: boolean } = {};
    expect(await ask(fetchImpl as unknown as typeof fetch, diag)).toEqual({
      kind: 'http',
      status: 400,
    });
    expect(diag.streamRefused).toBeUndefined();
  });
});
