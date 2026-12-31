import { z } from 'zod';
import { aiChat } from './config.js';
import { type ParsedResponse, readUsage, usageSchema } from './request.js';
import { readToolCalls, toolCallSchema } from './tools.js';

const chunkSchema = z.object({
  choices: z
    .array(
      z.object({
        delta: z
          .object({
            content: z.string().nullish(),
            tool_calls: z.array(toolCallSchema).nullish(),
          })
          .nullish(),
        finish_reason: z.string().nullish(),
      }),
    )
    .nullish(),
  usage: usageSchema.nullish(),
  /** A provider that fails mid-stream sends an error object instead of a chunk. */
  error: z.unknown().optional(),
});

/**
 * Reads an OpenAI-style server-sent-event stream into the same shape as a plain response. Calls
 * `onText` with all the content so far after each chunk that added some (the caller decides what
 * of it to show). Undefined when the stream is not a completion: an error event, nothing at all,
 * a stream that ends without `[DONE]` or a finish reason (cut off), or more than
 * `aiChat.stream.maxBytes`. Lines that are not JSON are skipped.
 */
export async function readStream(
  body: ReadableStream<Uint8Array>,
  onText?: (content: string) => void,
  maxBytes: number = aiChat.stream.maxBytes,
): Promise<ParsedResponse | undefined> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let bytes = 0;
  let content = '';
  let finishReason: string | undefined;
  /** Calls by index: the first piece names the function, the rest extend its arguments. */
  const calls = new Map<number, { id: string; function: { name: string; arguments: string } }>();
  let usage: ParsedResponse['usage'];
  let chunks = 0;
  let failed = false;
  let done = false;

  /** Handles one complete line; true when the stream says it is done. */
  const line = (raw: string): boolean => {
    const text = raw.trim();
    if (!text.startsWith('data:')) return false;
    const data = text.slice(5).trim();
    if (data === '[DONE]') {
      done = true;
      return true;
    }
    let json: unknown;
    try {
      json = JSON.parse(data);
    } catch {
      return false;
    }
    const parsed = chunkSchema.safeParse(json);
    if (!parsed.success) return false;
    if (parsed.data.error !== undefined) {
      failed = true;
      return true;
    }
    chunks++;
    if (parsed.data.usage) usage = readUsage(parsed.data.usage);
    const choice = parsed.data.choices?.[0];
    if (choice?.finish_reason) finishReason = choice.finish_reason;
    for (const piece of choice?.delta?.tool_calls ?? []) {
      const index = piece.index ?? 0;
      const call = calls.get(index) ?? { id: '', function: { name: '', arguments: '' } };
      calls.set(index, call);
      call.id ||= piece.id ?? '';
      call.function.name ||= piece.function?.name ?? '';
      call.function.arguments += piece.function?.arguments ?? '';
    }
    const delta = choice?.delta?.content;
    if (delta) {
      content += delta;
      onText?.(content);
    }
    return false;
  };

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) {
        failed = true;
        break;
      }
      // `stream: true` keeps a character split across two reads whole.
      buffer += decoder.decode(value, { stream: true });
      let newline = buffer.indexOf('\n');
      let finished = false;
      while (newline !== -1) {
        finished = line(buffer.slice(0, newline)) || finished;
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf('\n');
      }
      if (finished) break;
    }
    if (!failed && buffer !== '') line(buffer + decoder.decode());
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  // A stream cut off before it said it was finished is not an answer: half of one would be posted.
  if (failed || chunks === 0 || (!done && finishReason === undefined)) return undefined;
  const toolCalls = readToolCalls(calls.values());
  return {
    content,
    ...(toolCalls.length > 0 ? { toolCalls } : {}),
    truncated: finishReason === 'length',
    ...(finishReason ? { finishReason } : {}),
    usage,
  };
}
