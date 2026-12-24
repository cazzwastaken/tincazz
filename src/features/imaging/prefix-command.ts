import { type Args, container } from '@sapphire/framework';
import type { AttachmentBuilder, Message, MessageReplyOptions } from 'discord.js';
import { mentionLeftToAiChat } from '../ai-chat/index.js';
import { serverPrefix } from '../settings/prefix.js';
import { commandRemainder } from './args.js';
import { imageCooldown } from './cooldown.js';
import {
  canAttachFiles,
  prefixImageError,
  prefixImageFailure,
  prefixImageUsage,
  prefixTyping,
} from './discord-replies.js';
import { ImagingError, messages } from './errors.js';

// Imported by the image commands directly, not through `index.ts`: this file needs AI chat, and AI
// chat imports this folder's index.

/**
 * Whether a prefix image command should run for `message`: in a server (DMs and the like have the
 * slash commands), and not a mention (`@Tincazz pet ...`) that is left to AI chat where AI chat
 * answers. The image commands' names are common words, so "@bot pet names?" is a question.
 */
export function prefixImageGuard(message: Message, args: Args): message is Message<true> {
  if (!message.inGuild()) return false;
  return !mentionLeftToAiChat(container.aiChat, container.db, message, args.commandContext.prefix);
}

/** How a prefix image command was invoked. */
export interface PrefixInvocation {
  /** the server's prefix, for usage text */
  prefix: string;
  /** the command name or alias as typed (`deepfry` for `?deepfry`) */
  invoked: string;
}

/**
 * What `parse` answers instead of arguments: `{ error: 'usage' }` shows the usage card (what the
 * parsers in `args.ts` return), `{ reject }` an error card with that text.
 */
export type PrefixRefusal = { error: 'usage' } | { reject: string };

/** What `produce` hands back: `Produced`, or a file with more to send (a quote's buttons). */
type PrefixProduced = { file: AttachmentBuilder; content?: string } | { error: string | null };

interface PrefixImageBase<R extends object, P extends PrefixProduced> {
  usage: (prefix: string) => string;
  /**
   * The arguments from the words after the command, or a refusal. An `ImagingError` it throws
   * (text that cannot be drawn, say) is answered as an error card.
   */
  parse: (rest: string, invocation: PrefixInvocation) => R;
  /** The reply for a file, when it is more than the file and its `content`. */
  reply?: (result: Extract<P, { file: AttachmentBuilder }>) => MessageReplyOptions;
}

type Parsed<R> = Exclude<R, PrefixRefusal>;

/** What `inputs` answers instead of a source: text for an error card, `null` for the usage card. */
type InputsRefusal = { error: string | null };

/** A command that resolves its source before "typing..." shows. */
export interface PrefixImageSpec<R extends object, I extends object, P extends PrefixProduced>
  extends PrefixImageBase<R, P> {
  /** The source (lookups of users and replied-to messages), or an `InputsRefusal`. */
  inputs: (parsed: Parsed<R>) => Promise<I>;
  /** Makes the image. Runs after "typing..." is shown. */
  produce: (parsed: Parsed<R>, inputs: Exclude<I, InputsRefusal>) => Promise<P>;
}

/** A command whose `produce` resolves its own source, with "typing..." already showing. */
export interface PrefixImageDirectSpec<R extends object, P extends PrefixProduced>
  extends PrefixImageBase<R, P> {
  inputs?: undefined;
  produce: (parsed: Parsed<R>) => Promise<P>;
}

/**
 * Runs a prefix image command: the guard (`prefixImageGuard`), the Attach Files check, `parse`,
 * `inputs`, "typing...", `produce`, then the reply with the file, or an error or usage card. The
 * steps and their order are the same for every command, so their answers stay in step. The whole
 * run is inside `imageCooldown`: one that made no image does not use up the user's cooldown.
 */
export function runPrefixImage<R extends object, I extends object, P extends PrefixProduced>(
  message: Message,
  args: Args,
  spec: PrefixImageSpec<R, I, P>,
): Promise<unknown>;
export function runPrefixImage<R extends object, P extends PrefixProduced>(
  message: Message,
  args: Args,
  spec: PrefixImageDirectSpec<R, P>,
): Promise<unknown>;
export function runPrefixImage<R extends object, I extends object, P extends PrefixProduced>(
  message: Message,
  args: Args,
  spec: PrefixImageSpec<R, I, P> | PrefixImageDirectSpec<R, P>,
): Promise<unknown> {
  return imageCooldown(args.command, message.author.id, () => prefixImage(message, args, spec));
}

async function prefixImage<R extends object, I extends object, P extends PrefixProduced>(
  message: Message,
  args: Args,
  spec: PrefixImageSpec<R, I, P> | PrefixImageDirectSpec<R, P>,
): Promise<unknown> {
  if (!prefixImageGuard(message, args)) return;
  if (!(await canAttachFiles(message))) {
    return message.reply(prefixImageError(messages.noAttachFiles));
  }
  const prefix = serverPrefix(message.guildId);
  const usage = spec.usage(prefix);
  const invoked = args.commandContext.commandName;

  let parsed: R;
  try {
    parsed = spec.parse(commandRemainder(message.content, prefix, invoked), { prefix, invoked });
  } catch (error) {
    if (error instanceof ImagingError) return message.reply(prefixImageError(error.message));
    throw error;
  }
  if ('reject' in parsed) return message.reply(prefixImageError(String(parsed.reject)));
  if ('error' in parsed) return message.reply(prefixImageUsage(usage));
  const given = parsed as Parsed<R>;

  let result: P;
  if (spec.inputs) {
    const inputs = await spec.inputs(given);
    if ('error' in inputs) {
      return message.reply(prefixImageFailure(inputs as InputsRefusal, usage));
    }
    await prefixTyping(message);
    result = await spec.produce(given, inputs as Exclude<I, InputsRefusal>);
  } else {
    await prefixTyping(message);
    result = await spec.produce(given);
  }

  if ('file' in result) {
    const sent = result as Extract<P, { file: AttachmentBuilder }>;
    return message.reply(
      spec.reply?.(sent) ?? {
        files: [sent.file],
        ...(sent.content === undefined ? {} : { content: sent.content }),
      },
    );
  }
  return message.reply(prefixImageFailure(result, usage));
}
