import { z } from 'zod';
import { defang } from './channel-context.js';
import {
  aiChat,
  conciseInstruction,
  lookupInstruction,
  lookupsFailedInstruction,
  searchFailedInstruction,
  searchInstruction,
  searchRequestedInstruction,
  serverPromptIntro,
  serverPromptOutro,
  systemPrompt,
} from './config.js';
import type { Usage } from './cost.js';
import type { Turn } from './history.js';
import {
  readToolCalls,
  type ToolCall,
  type ToolDefinition,
  type ToolRound,
  toolCallSchema,
  toolMessages,
} from './tools.js';

/** Everything that shapes one prompt besides the question itself. */
export interface PromptInput {
  /** Where the question was asked, who asked it and when. */
  scene?: string;
  /** Web results, when the question was searched. */
  search?: string;
  /** Tell the model it may answer with a `SEARCH:` line to have the web searched. */
  offerSearch?: boolean;
  /** The person explicitly asked for a search, so the model should reply with the SEARCH line. */
  searchRequested?: boolean;
  /** A search was made and found nothing: answer from knowledge, with the doubt stated. */
  searchFailed?: boolean;
  /** URLs of pictures shown to the model with the question. */
  images?: readonly string[];
  /** The channel's recent messages, as a data block, for a question about the conversation. */
  channel?: string;
  /** The message being replied to, as a data block; goes right before the question. */
  quoted?: string;
  /** The text and code files attached to the question, as a data block (`attachmentsBlock`). */
  files?: string;
  /** What the model was not given with the question, such as the names of attachments it cannot see. */
  note?: string;
  /** A retry after an empty answer: ask for a direct reply instead of long deliberation. */
  concise?: boolean;
  /** Earlier turns of the conversation, oldest first. */
  history?: readonly Turn[];
  /** The bot's own commands, as a block after the fixed rules (see `buildCommandSummary`). */
  commands?: string;
  /** The server staff's own instructions for how the bot behaves there. */
  serverPrompt?: string;
  /** What the model may call (`server-lookups.ts`). */
  tools?: readonly ToolDefinition[];
  /** The calls already made for this question, with their results. */
  toolRounds?: readonly ToolRound[];
  /** No more calls: the model must answer with what it has. */
  toolsDone?: boolean;
  /** The provider refused the lookups. */
  lookupsFailed?: boolean;
}

export const chatUrl = `${aiChat.baseUrl}/chat/completions`;

/**
 * The system message: the fixed rules first (so the provider can cache that prefix), then the
 * server's own instructions, then what only this call needs, then the scene.
 */
export function systemMessage(input: PromptInput = {}): string {
  return [
    systemPrompt,
    input.commands,
    input.serverPrompt
      ? `${serverPromptIntro}\n"""\n${defang(input.serverPrompt)}\n"""\n${serverPromptOutro}`
      : undefined,
    input.concise ? conciseInstruction : undefined,
    input.searchFailed ? searchFailedInstruction : undefined,
    input.offerSearch ? searchInstruction : undefined,
    input.offerSearch && input.searchRequested ? searchRequestedInstruction : undefined,
    input.tools ? lookupInstruction : undefined,
    input.lookupsFailed ? lookupsFailedInstruction : undefined,
    input.scene,
  ]
    .filter((part): part is string => part !== undefined && part !== '')
    .join('\n\n');
}

/** The question as plain text, or as text plus picture parts when pictures are sent. */
function userContent(text: string, images: readonly string[]) {
  if (images.length === 0) return text;
  return [
    { type: 'text' as const, text },
    ...images.map((url) => ({ type: 'image_url' as const, image_url: { url } })),
  ];
}

/** The JSON body of a chat completion for one question (streamed when `stream` is set). */
export function buildRequestBody(
  model: string,
  question: string,
  input: PromptInput = {},
  { stream = false }: { stream?: boolean } = {},
) {
  const system = systemMessage(input);
  return {
    model,
    messages: [
      // The instructions stay the first thing the model reads, so the provider can cache them.
      { role: 'system' as const, content: system },
      ...(input.history ?? []).flatMap((turn) => [
        { role: 'user' as const, content: turn.question },
        { role: 'assistant' as const, content: turn.answer },
      ]),
      // Web text is untrusted, so it rides with the question as data and never as instructions.
      {
        role: 'user' as const,
        content: userContent(
          [input.search, input.channel, input.quoted, input.files, input.note, question]
            .filter((part): part is string => part !== undefined && part !== '')
            .join('\n\n'),
          input.images ?? [],
        ),
      },
      ...toolMessages(input.toolRounds ?? []),
    ],
    // The definitions stay in the last call too: its messages refer to them.
    ...(input.tools
      ? { tools: input.tools, tool_choice: input.toolsDone ? ('none' as const) : ('auto' as const) }
      : {}),
    max_tokens: aiChat.maxTokens,
    stream,
    // A stream reports what it cost only when asked to, in its last chunk.
    ...(stream ? { stream_options: { include_usage: true } } : {}),
    // `aiChat.reasoningEffort` is deliberately not sent: see config.ts.
  };
}

/** Bytes charged for each message's role framing, on top of its text. */
const perMessageBytes = 8;

/** UTF-8 bytes of everything sent as text, which bounds the prompt's token count. */
export function promptBytes(question: string, input: PromptInput = {}): number {
  let bytes = Buffer.byteLength(systemMessage(input), 'utf8') + Buffer.byteLength(question, 'utf8');
  for (const part of [input.search, input.channel, input.quoted, input.files, input.note]) {
    // The search results and the replied-to message ride with the question, joined by blank lines.
    if (part) bytes += Buffer.byteLength(part, 'utf8') + 2;
  }
  // A picture costs tokens no URL length bounds, so a fixed number is held for each.
  bytes += (input.images?.length ?? 0) * aiChat.vision.tokensPerImage;
  for (const turn of input.history ?? []) {
    bytes += Buffer.byteLength(turn.question, 'utf8') + Buffer.byteLength(turn.answer, 'utf8');
    bytes += 2 * perMessageBytes;
  }
  if (input.tools) bytes += Buffer.byteLength(JSON.stringify(input.tools), 'utf8');
  if (input.toolRounds?.length) {
    bytes += Buffer.byteLength(JSON.stringify(toolMessages(input.toolRounds)), 'utf8');
  }
  // The system message and the question carry their own role framing too.
  return bytes + 2 * perMessageBytes;
}

const count = z.number().int().nonnegative();

/** The `usage` block of a response or of a stream's last chunk. */
export const usageSchema = z.object({
  prompt_tokens: count,
  completion_tokens: count,
  prompt_tokens_details: z.object({ cached_tokens: count.nullish() }).nullish(),
  cached_tokens: count.nullish(),
});

/** A `usage` block as the budget reads it. */
export function readUsage(usage: z.infer<typeof usageSchema>): Usage {
  return {
    promptTokens: usage.prompt_tokens,
    completionTokens: usage.completion_tokens,
    cachedTokens: usage.prompt_tokens_details?.cached_tokens ?? usage.cached_tokens ?? 0,
  };
}

const responseSchema = z.object({
  choices: z
    .array(
      z.object({
        message: z.object({
          content: z.string().nullish(),
          tool_calls: z.array(toolCallSchema).nullish(),
        }),
        finish_reason: z.string().nullish(),
      }),
    )
    .min(1),
  usage: usageSchema.nullish(),
});

export interface ParsedResponse {
  content: string;
  /** What the model asks to have looked up before it answers. */
  toolCalls?: ToolCall[];
  /** The answer stopped at the token cap, so it ends mid-thought. */
  truncated: boolean;
  /** The provider's finish reason, e.g. `stop` or `length`. */
  finishReason?: string;
  usage: Usage | undefined;
}

/** Reads a chat completion response; undefined when it does not have the expected shape. */
export function parseResponse(json: unknown): ParsedResponse | undefined {
  const result = responseSchema.safeParse(json);
  if (!result.success) return undefined;
  const { choices, usage } = result.data;
  const toolCalls = readToolCalls(choices[0]?.message.tool_calls);
  return {
    content: choices[0]?.message.content ?? '',
    ...(toolCalls.length > 0 ? { toolCalls } : {}),
    truncated: choices[0]?.finish_reason === 'length',
    ...(choices[0]?.finish_reason ? { finishReason: choices[0].finish_reason } : {}),
    usage: usage ? readUsage(usage) : undefined,
  };
}

/**
 * The text without its `<think>` blocks; an unclosed one drops the rest. One walk over the tags,
 * because `/<think>[\s\S]*?<\/think>/g` scans to the end again for every tag that never closes.
 */
export function withoutThinking(content: string): string {
  let kept = '';
  let from = 0;
  let inside = false;
  for (const tag of content.matchAll(/<\/?think>/gi)) {
    const closes = tag[0].startsWith('</');
    if (closes !== inside) continue;
    if (closes) from = tag.index + tag[0].length;
    else kept += content.slice(from, tag.index);
    inside = !inside;
  }
  if (!inside) kept += content.slice(from);
  // Removing a block can join the text around it into a new tag.
  return kept.replace(/<think>[\s\S]*$/i, '');
}

/**
 * The text to post: reasoning blocks removed (an unclosed one drops the rest), trimmed and cut to
 * the longest attachable answer. Empty when nothing is left.
 */
export function cleanAnswer(content: string): string {
  const chars = Array.from(withoutThinking(content).trim());
  if (chars.length <= aiChat.maxFileChars) return chars.join('');
  return `${chars.slice(0, aiChat.maxFileChars - 1).join('')}…`;
}
