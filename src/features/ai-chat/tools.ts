import { z } from 'zod';

/** A function the model may call, as the chat completions API takes it. */
export interface ToolDefinition {
  type: 'function';
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

/** One call the model made. `arguments` is JSON text as the model wrote it: untrusted. */
export interface ToolCall {
  id: string;
  name: string;
  arguments: string;
}

/** The calls of one model turn, each with what it returned. */
export type ToolRound = readonly { call: ToolCall; result: string }[];

/** A call in a response, or a piece of one in a stream (`index` says which call it belongs to). */
export const toolCallSchema = z.object({
  index: z.number().int().nonnegative().nullish(),
  id: z.string().nullish(),
  function: z.object({ name: z.string().nullish(), arguments: z.string().nullish() }).nullish(),
});

/** The calls that name a function, each with an ID to answer to. */
export function readToolCalls(
  raw: Iterable<z.infer<typeof toolCallSchema>> | null | undefined,
): ToolCall[] {
  const calls: ToolCall[] = [];
  for (const { id, function: fn } of raw ?? []) {
    if (!fn?.name) continue;
    calls.push({ id: id || `call_${calls.length}`, name: fn.name, arguments: fn.arguments ?? '' });
  }
  return calls;
}

/** JSON text a provider accepts back: what the model wrote, or an empty object when it is broken. */
function validArguments(text: string): string {
  try {
    JSON.parse(text);
    return text;
  } catch {
    return '{}';
  }
}

/** The rounds as messages: the assistant's calls, then one `tool` message for each. */
export function toolMessages(rounds: readonly ToolRound[]) {
  return rounds.flatMap((round) => [
    {
      role: 'assistant' as const,
      content: null,
      tool_calls: round.map(({ call }) => ({
        id: call.id,
        type: 'function' as const,
        function: { name: call.name, arguments: validArguments(call.arguments) },
      })),
    },
    ...round.map(({ call, result }) => ({
      role: 'tool' as const,
      tool_call_id: call.id,
      content: result,
    })),
  ]);
}
