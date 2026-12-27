import {
  type ActionRowBuilder,
  type AttachmentBuilder,
  type ButtonBuilder,
  type CommandInteraction,
  type GuildMember,
  type GuildTextBasedChannel,
  type Message,
  MessageReferenceType,
} from 'discord.js';
import { accents, card, cardReply, errorReply } from '../ui/index.js';
import { conversationAlt } from './alt-text.js';
import { limits } from './config.js';
import { type InteractionContext, invokerMember, messageMentionNames } from './discord-inputs.js';
import { messageSnapshot, readableChannel, writtenByPerson } from './discord-messages.js';
import {
  type ProduceDeps,
  type Produced,
  produceQuoteImage,
  queuedJob,
} from './discord-produce.js';
import { ImagingError, messages } from './errors.js';
import { quoteText } from './quote.js';
import { restyleRow } from './quote-buttons.js';
import { type ChainWalk, chainFits, chainNote, walkChain } from './quote-chain.js';
import { renderConversation } from './quote-conversation.js';
import type { QuoteThemeName } from './quote-themes.js';

/** What was asked for: the look, and how many messages of the reply chain (1 for none). */
export interface QuoteRequest {
  theme: QuoteThemeName;
  chain: number;
}

/** A finished quote: the GIF, the restyle buttons (none where they could not work) and a note. */
export type QuoteProduced =
  | {
      file: AttachmentBuilder;
      components: ActionRowBuilder<ButtonBuilder>[];
      /** why a chain that was asked for has only the one message, if it does */
      note: string | null;
    }
  | { error: string | null };

/** The ID a message replies to, only for a plain reply in its own channel and guild. */
export function replyParentId(message: Message): string | null {
  const reference = message.reference;
  if (!reference?.messageId) return null;
  if (reference.type !== undefined && reference.type !== MessageReferenceType.Default) return null;
  if (reference.channelId !== message.channelId) return null;
  if (reference.guildId !== undefined && reference.guildId !== message.guildId) return null;
  return reference.messageId;
}

/** The text a message would show on a quote, or `null` when it has none that can be quoted. */
function quotable(message: Message, viewer: GuildMember | null): string | null {
  if (!writtenByPerson(message)) return null;
  try {
    return quoteText(message.content, messageMentionNames(message, viewer));
  } catch (error) {
    if (error instanceof ImagingError) return null;
    throw error;
  }
}

/**
 * The reply chain above `target` in `channel` (already checked readable by the invoker and the
 * bot): at most `depth` messages, each fetched from that channel only, each written by a person
 * with quotable text, all within the chain's text limits. `target` has been checked by the caller.
 */
export async function quoteChain(
  target: Message,
  channel: GuildTextBasedChannel,
  viewer: GuildMember | null,
  depth: number,
): Promise<ChainWalk<Message>> {
  const texts = new Map<string, string>();
  const targetText = quotable(target, viewer);
  if (targetText !== null) texts.set(target.id, targetText);
  return walkChain(
    target,
    {
      id: (message) => message.id,
      parentId: replyParentId,
      fetch: async (id) => {
        const message = await channel.messages.fetch(id).catch(() => null);
        return message?.channelId === channel.id && message.guildId === channel.guildId
          ? message
          : null;
      },
      check: (message, newer) => {
        const text = quotable(message, viewer);
        if (text === null) return 'excluded';
        const all = [...newer.map((m) => texts.get(m.id) ?? ''), text];
        if (!chainFits(all)) return 'budget';
        texts.set(message.id, text);
        return 'ok';
      },
    },
    Math.min(depth, limits.quoteChainMessages),
  );
}

/**
 * Quotes `target` for the invoker of `context`: the single poster, or with `request.chain` above 1
 * the conversation it ends (where the bot and the invoker can read the channel's history; else the
 * single poster and a note). Refuses a target not written by a person or without quotable text
 * before anything is fetched or queued. The restyle buttons come only where the bot can fetch the
 * message again.
 */
export async function produceQuote(
  context: InteractionContext,
  target: Message,
  request: QuoteRequest,
  deps: ProduceDeps = {},
): Promise<QuoteProduced> {
  if (!writtenByPerson(target)) return { error: messages.quoteNotPerson };
  const viewer = await invokerMember(context.guild, context.user.id);
  try {
    quoteText(target.content, messageMentionNames(target, viewer));
  } catch (error) {
    if (error instanceof ImagingError) return { error: error.message };
    throw error;
  }
  const channel =
    target.guildId !== null && target.guildId === context.guildId
      ? await readableChannel(context, target.channelId)
      : null;
  const asked = Math.min(Math.max(1, request.chain), limits.quoteChainMessages);
  const walk: ChainWalk<Message> =
    asked < 2
      ? { messages: [target], stop: 'limit' }
      : channel
        ? await quoteChain(target, channel, viewer, asked)
        : { messages: [target], stop: 'unreadable' };

  let produced: Produced;
  if (walk.messages.length > 1) {
    const snapshots = await Promise.all(
      walk.messages.map((message) => messageSnapshot(message, viewer, { avatarSize: 128 })),
    );
    produced = await queuedJob(
      'quote',
      'quote.gif',
      conversationAlt,
      context.user.id,
      deps,
      async (fetch, signal, deadline) => {
        const quote = await renderConversation(snapshots, {
          fetch,
          signal,
          deadline,
          theme: request.theme,
        });
        return { gif: quote.gif, step: quote.step };
      },
    );
  } else {
    const snapshot = await messageSnapshot(target, viewer, { avatarSize: 512 });
    produced = await produceQuoteImage(snapshot, context.user.id, deps, { theme: request.theme });
  }
  if (!('file' in produced)) return produced;
  const components = channel
    ? [
        restyleRow({
          theme: request.theme,
          chain: asked,
          channelId: target.channelId,
          messageId: target.id,
          userId: context.user.id,
        }),
      ]
    : [];
  return { file: produced.file, components, note: chainNote(asked, walk) };
}

/**
 * Finishes `/quote` or the "Quote message" menu, whose reply is already deferred publicly: edits in
 * the quote and its buttons, and says privately why a chain asked for has only one message. A
 * failure drops the public reply and answers privately (as `replyWithImage` does); an unexpected
 * error drops it too and is rethrown.
 */
export async function replyWithQuote(
  interaction: CommandInteraction,
  run: () => Promise<QuoteProduced>,
): Promise<void> {
  let result: QuoteProduced;
  try {
    result = await run();
  } catch (error) {
    await interaction.deleteReply().catch(() => undefined);
    throw error;
  }
  if ('file' in result) {
    await interaction.editReply({ files: [result.file], components: result.components });
    if (result.note) {
      await interaction.followUp(cardReply(card(accents.brand, result.note), { ephemeral: true }));
    }
    return;
  }
  await interaction.deleteReply().catch(() => undefined);
  await interaction.followUp(errorReply(result.error ?? messages.messageNotFound));
}

/** A prefix quote's reply: the GIF and its buttons, with the note in small print when there is one. */
export function prefixQuoteReply(result: Extract<QuoteProduced, { file: AttachmentBuilder }>) {
  return {
    files: [result.file],
    components: result.components,
    ...(result.note ? { content: `-# ${result.note}` } : {}),
  };
}
