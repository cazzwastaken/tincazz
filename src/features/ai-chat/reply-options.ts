import { MessageFlags } from 'discord.js';
import type { answerButtons } from './buttons.js';
import { aiChat } from './config.js';
import { fileExcerpt } from './format.js';

/** How every answer is posted: quiet, with no link embeds, even if the original was deleted. */
export interface ReplyOptions {
  content?: string;
  embeds?: { title?: string; description: string; color: number }[];
  allowedMentions: { parse: []; repliedUser: false };
  flags?: number;
  /** The buttons under an answer (see `answerButtons`). */
  components?: typeof answerButtons;
  /** An attached file (the whole of an answer too long for an embed). */
  files?: { attachment: Buffer; name: string }[];
  failIfNotExists: false;
}

export function replyOptions(content: string): ReplyOptions {
  return {
    content,
    allowedMentions: { parse: [], repliedUser: false },
    flags: MessageFlags.SuppressEmbeds,
    failIfNotExists: false,
  };
}

/**
 * An answer as an embed. It has no `SuppressEmbeds` flag (that would hide the embed too), which is
 * fine: an embed description never unfurls a link.
 */
export function embedReplyOptions(description: string, title?: string): ReplyOptions {
  return {
    embeds: [{ ...(title ? { title } : {}), description, color: aiChat.embedColor }],
    allowedMentions: { parse: [], repliedUser: false },
    failIfNotExists: false,
  };
}

/** An answer too long for an embed: its start in the message, the whole text as a file. */
export function fileReplyOptions(body: string): ReplyOptions {
  return {
    content: `${fileExcerpt(body)}\n\n-# The full answer is attached.`,
    files: [{ attachment: Buffer.from(body, 'utf8'), name: aiChat.answerFileName }],
    allowedMentions: { parse: [], repliedUser: false },
    flags: MessageFlags.SuppressEmbeds,
    failIfNotExists: false,
  };
}
