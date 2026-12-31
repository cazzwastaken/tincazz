import { aiChat } from './config.js';
import type { Usage } from './cost.js';
import {
  buildRequestBody,
  chatUrl,
  cleanAnswer,
  type ParsedResponse,
  type PromptInput,
  parseResponse,
} from './request.js';
import { readStream } from './stream.js';
import type { ToolCall } from './tools.js';

/**
 * What came back from one call. `http` and `network` (no response at all) were not billed, so
 * their reservation is released; a timeout or `invalid` (a body that cannot be read, or one cut
 * off after the provider began to answer) may have been billed and keeps it. Nothing here carries
 * a response body or the key: only a kind and a status are ever logged.
 */
export type AskResult =
  | { kind: 'answer'; text: string; usage: Usage | undefined }
  /** The model wants these looked up before it answers. Only while the prompt still offers it. */
  | { kind: 'tools'; calls: ToolCall[]; usage: Usage | undefined }
  /** No text: `truncated` when the model stopped at the token cap (all of it went on reasoning). */
  | { kind: 'empty'; usage: Usage | undefined; truncated?: true }
  | { kind: 'http'; status: number }
  | { kind: 'timeout' }
  | { kind: 'network' }
  | { kind: 'invalid' };

/**
 * What one call can tell an operator without ever carrying message text, the key or a response
 * body: timing, the finish reason, a short error code and the provider's request ID. Filled in by
 * `askModel` when the caller passes one.
 */
export interface AskDiagnostics {
  elapsedMs?: number;
  finishReason?: string;
  /** `error.code` or `error.type` of an error body, only when it is a short identifier. */
  code?: string;
  requestId?: string;
  /** The `retry-after` header, only when it is a short token (seconds or a date). */
  retryAfter?: string;
  /** Characters the model returned before reasoning was stripped. */
  contentChars?: number;
  /** A streamed request was refused, and the call was made again without streaming. */
  streamRefused?: boolean;
  /** A stream ended without reporting usage, so its worst case stays reserved. */
  streamWithoutUsage?: boolean;
}

/** A header or error code worth logging: a short identifier, never free text. */
function token(value: unknown): string | undefined {
  return typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,64}$/.test(value) ? value : undefined;
}

export interface AskOptions {
  /** Receives timing and provider identifiers; see `AskDiagnostics`. */
  diag?: AskDiagnostics;
  fetch: typeof fetch;
  apiKey: string;
  model: string;
  question: string;
  /** The scene, search results and earlier turns, if any. */
  prompt?: PromptInput;
  timeoutMs?: number;
  /** Ask for a stream; a provider that answers with plain JSON instead is read as usual. */
  stream?: boolean;
  /** Receives the content so far while a stream comes in (reasoning included: see `progress.ts`). */
  onText?: (content: string) => void;
}

export async function askModel(options: AskOptions): Promise<AskResult> {
  const {
    fetch: fetchImpl,
    apiKey,
    model,
    question,
    prompt,
    timeoutMs = aiChat.timeoutMs,
    diag,
    stream = false,
    onText,
  } = options;
  const started = Date.now();
  let answering = false;
  try {
    const response = await fetchImpl(chatUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(buildRequestBody(model, question, prompt, { stream })),
      signal: AbortSignal.timeout(timeoutMs),
    });
    // A provider that rejects the stream fields answers once more without them. A refusal of
    // something else (pictures) is refused again and reported as before.
    if (stream && response.status >= 400 && response.status < 500 && response.status !== 429) {
      await response.body?.cancel().catch(() => undefined);
      const plain = await askModel({ ...options, stream: false });
      if (diag && plain.kind !== 'http') diag.streamRefused = true;
      return plain;
    }
    if (diag) {
      const requestId = token(
        response.headers?.get('x-request-id') ?? response.headers?.get('request-id'),
      );
      const retryAfter = token(response.headers?.get('retry-after'));
      if (requestId) diag.requestId = requestId;
      if (retryAfter) diag.retryAfter = retryAfter;
    }
    if (!response.ok) {
      if (diag) {
        // Only the short error code is read: the message of an error body can echo the prompt.
        const body = (await response.json().catch(() => undefined)) as
          | { error?: { code?: unknown; type?: unknown } }
          | undefined;
        const code = token(body?.error?.code) ?? token(body?.error?.type);
        if (code) diag.code = code;
      }
      await response.body?.cancel().catch(() => undefined);
      return { kind: 'http', status: response.status };
    }
    answering = true;
    const streamed =
      stream && (response.headers?.get('content-type') ?? '').includes('text/event-stream');
    let parsed: ParsedResponse | undefined;
    if (streamed && response.body) {
      parsed = await readStream(response.body, onText);
      if (diag && parsed && !parsed.usage) diag.streamWithoutUsage = true;
    } else {
      parsed = parseResponse(await response.json());
    }
    if (!parsed) return { kind: 'invalid' };
    if (diag) {
      diag.contentChars = parsed.content.length;
      const finish = token(parsed.finishReason);
      if (finish) diag.finishReason = finish;
    }
    if (parsed.toolCalls && prompt?.tools && !prompt.toolsDone) {
      return { kind: 'tools', calls: parsed.toolCalls, usage: parsed.usage };
    }
    const cleaned = cleanAnswer(parsed.content);
    // Mark an answer cut at the token cap instead of posting it as if it were finished.
    const text = parsed.truncated && cleaned !== '' ? cleanAnswer(`${cleaned}…`) : cleaned;
    return text === ''
      ? { kind: 'empty', usage: parsed.usage, ...(parsed.truncated ? { truncated: true } : {}) }
      : { kind: 'answer', text, usage: parsed.usage };
  } catch (error) {
    const name = error instanceof Error ? error.name : '';
    if (name === 'TimeoutError' || name === 'AbortError') return { kind: 'timeout' };
    // Once the provider said 200 it may bill the call, even if the body is not JSON or the
    // connection dropped halfway.
    return { kind: answering ? 'invalid' : 'network' };
  } finally {
    if (diag) diag.elapsedMs = Date.now() - started;
  }
}
