import { aiChat } from './config.js';

export interface Usage {
  promptTokens: number;
  completionTokens: number;
  /** Part of `promptTokens` that was served from the provider's cache. */
  cachedTokens: number;
}

/** USD to whole pico-USD. */
export function usdToPico(usd: number): number {
  return Math.round(usd * aiChat.picoPerUsd);
}

export function picoToUsd(pico: number): number {
  return pico / aiChat.picoPerUsd;
}

/** What a finished call cost, from the response's `usage`. Completion covers reasoning tokens. */
export function costPico({ promptTokens, completionTokens, cachedTokens }: Usage): number {
  const cached = Math.min(Math.max(cachedTokens, 0), promptTokens);
  return (
    (promptTokens - cached) * aiChat.prices.input +
    cached * aiChat.prices.cachedInput +
    completionTokens * aiChat.prices.output
  );
}

/**
 * The most a call can cost, reserved before it is made. Byte-level BPE never makes more tokens
 * than bytes, so the prompt's UTF-8 length bounds the input; the output is capped by `max_tokens`.
 */
export function worstCaseCostPico(promptBytes: number): number {
  return (
    (promptBytes + aiChat.templateOverheadTokens) * aiChat.prices.input +
    aiChat.maxTokens * aiChat.prices.output
  );
}
