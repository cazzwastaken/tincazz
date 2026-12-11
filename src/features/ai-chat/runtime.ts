import type { Env } from '../../config/env.js';
import { aiChat } from './config.js';
import { usdToPico } from './cost.js';
import { createLimits, type Limits } from './limits.js';
import type { Transport } from './pages.js';

/** What AI chat needs at run time. It exists only when an API key is set. */
export interface AiChatRuntime {
  apiKey: string;
  model: string;
  /** The daily cap in pico-USD. */
  capPico: number;
  fetch: typeof fetch;
  /** Downloads the text and code files attached to a question (default: `fetch`). */
  fileFetch?: typeof fetch;
  limits: Limits;
  /** Wait before the retry of a transient failure (default `aiChat.retryDelayMs`). */
  retryDelayMs?: number;
  /** Opens pages for the model (replaceable in tests; the default is the guarded transport). */
  pageTransport?: Transport;
  /** Base URL of the SearXNG instance. Unset means questions are answered without the web. */
  searxngUrl?: string;
  /** Stream answers into the reply as they are written (`AI_CHAT_STREAM`). */
  stream?: boolean;
  /**
   * Set once the provider refused a stream or ended one without usage: every later call is a
   * plain request, which reports what it cost.
   */
  streamOff?: boolean;
}

declare module '@sapphire/pieces' {
  interface Container {
    /** Unset means AI chat is fully off. */
    aiChat?: AiChatRuntime;
  }
}

/** The runtime for this environment, or undefined (feature off) without `REFUSELESS_API_KEY`. */
export function createAiChatRuntime(env: Env, fetchImpl: typeof fetch = fetch) {
  if (!env.REFUSELESS_API_KEY) return undefined;
  return {
    apiKey: env.REFUSELESS_API_KEY,
    model: env.AI_CHAT_MODEL ?? aiChat.defaultModel,
    capPico: usdToPico(env.AI_CHAT_DAILY_BUDGET_USD ?? aiChat.defaultDailyBudgetUsd),
    fetch: fetchImpl,
    limits: createLimits(),
    ...(env.SEARXNG_URL ? { searxngUrl: env.SEARXNG_URL } : {}),
    ...(env.AI_CHAT_STREAM ? { stream: true } : {}),
  } satisfies AiChatRuntime;
}
