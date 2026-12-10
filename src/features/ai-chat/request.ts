import { z } from 'zod';
import { aiChat, systemPrompt } from './config.js';
import type { Usage } from './cost.js';

export const chatUrl = `${aiChat.baseUrl}/chat/completions`;

/** The JSON body of a chat completion for one question. Text only, no history. */
export function buildRequestBody(model: string, question: string, context?: string) {
  return {
    model,
    messages: [
      // Appended, so the instructions stay a stable prefix the provider can cache.
      { role: 'system', content: context ? `${systemPrompt}\n\n${context}` : systemPrompt },
      { role: 'user', content: question },
    ],
    max_tokens: aiChat.maxTokens,
    stream: false,
    // `aiChat.reasoningEffort` is deliberately not sent: see config.ts.
  };
}

/** UTF-8 bytes of everything sent as text, which bounds the prompt's token count. */
export function promptBytes(question: string, context?: string): number {
  return (
    Buffer.byteLength(systemPrompt, 'utf8') +
    (context ? Buffer.byteLength(context, 'utf8') : 0) +
    Buffer.byteLength(question, 'utf8')
  );
}

const count = z.number().int().nonnegative();

const responseSchema = z.object({
  choices: z
    .array(
      z.object({
        message: z.object({ content: z.string().nullish() }),
        finish_reason: z.string().nullish(),
      }),
    )
    .min(1),
  usage: z
    .object({
      prompt_tokens: count,
      completion_tokens: count,
      prompt_tokens_details: z.object({ cached_tokens: count.nullish() }).nullish(),
      cached_tokens: count.nullish(),
    })
    .nullish(),
});

export interface ParsedResponse {
  content: string;
  /** The answer stopped at the token cap, so it ends mid-thought. */
  truncated: boolean;
  usage: Usage | undefined;
}

/** Reads a chat completion response; undefined when it does not have the expected shape. */
export function parseResponse(json: unknown): ParsedResponse | undefined {
  const result = responseSchema.safeParse(json);
  if (!result.success) return undefined;
  const { choices, usage } = result.data;
  return {
    content: choices[0]?.message.content ?? '',
    truncated: choices[0]?.finish_reason === 'length',
    usage: usage
      ? {
          promptTokens: usage.prompt_tokens,
          completionTokens: usage.completion_tokens,
          cachedTokens: usage.prompt_tokens_details?.cached_tokens ?? usage.cached_tokens ?? 0,
        }
      : undefined,
  };
}

/**
 * The text to post: reasoning blocks removed (an unclosed one drops the rest), trimmed and cut to
 * Discord's message limit. Empty when nothing is left.
 */
export function cleanAnswer(content: string): string {
  const withoutThinking = content
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<think>[\s\S]*$/i, '');
  const chars = Array.from(withoutThinking.trim());
  if (chars.length <= aiChat.maxReplyChars) return chars.join('');
  return `${chars.slice(0, aiChat.maxReplyChars - 1).join('')}…`;
}
