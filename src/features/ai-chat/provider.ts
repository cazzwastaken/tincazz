import { aiChat } from './config.js';
import type { Usage } from './cost.js';
import {
  buildRequestBody,
  chatUrl,
  cleanAnswer,
  type PromptInput,
  parseResponse,
} from './request.js';

/**
 * What came back from one call. `http` and `network` (no response at all) were not billed, so
 * their reservation is released; a timeout or an invalid body may have been billed and keeps it. Nothing here
 * carries a response body or the key: only a kind and a status are ever logged.
 */
export type AskResult =
  | { kind: 'answer'; text: string; usage: Usage | undefined }
  | { kind: 'empty'; usage: Usage | undefined }
  | { kind: 'http'; status: number }
  | { kind: 'timeout' }
  | { kind: 'network' }
  | { kind: 'invalid' };

export interface AskOptions {
  fetch: typeof fetch;
  apiKey: string;
  model: string;
  question: string;
  /** The scene, search results and earlier turns, if any. */
  prompt?: PromptInput;
  timeoutMs?: number;
}

export async function askModel({
  fetch: fetchImpl,
  apiKey,
  model,
  question,
  prompt,
  timeoutMs = aiChat.timeoutMs,
}: AskOptions): Promise<AskResult> {
  try {
    const response = await fetchImpl(chatUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(buildRequestBody(model, question, prompt)),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      return { kind: 'http', status: response.status };
    }
    const parsed = parseResponse(await response.json());
    if (!parsed) return { kind: 'invalid' };
    const cleaned = cleanAnswer(parsed.content);
    // Mark an answer cut at the token cap instead of posting it as if it were finished.
    const text = parsed.truncated && cleaned !== '' ? cleanAnswer(`${cleaned}…`) : cleaned;
    return text === ''
      ? { kind: 'empty', usage: parsed.usage }
      : { kind: 'answer', text, usage: parsed.usage };
  } catch (error) {
    const name = error instanceof Error ? error.name : '';
    if (name === 'TimeoutError' || name === 'AbortError') return { kind: 'timeout' };
    // A body that is not JSON (an HTML error page that still said 200) is a bad response.
    if (error instanceof SyntaxError) return { kind: 'invalid' };
    return { kind: 'network' };
  }
}
