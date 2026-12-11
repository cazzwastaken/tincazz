import { MessageFlags } from 'discord.js';
import type { ReplyOptions } from './respond.js';

/**
 * A reply as the payload of an edit. An edit only changes what it names, so the parts a plain
 * answer, an embed answer and an attached answer do not share are reset explicitly: no leftover
 * embed under a new text, no old file beside a new answer.
 */
export function editPayload(options: ReplyOptions) {
  return {
    content: options.content ?? '',
    embeds: options.embeds ?? [],
    files: options.files ?? [],
    attachments: [],
    components: options.components ?? [],
    allowedMentions: options.allowedMentions,
  };
}

/** A reply only the person who used a menu or button sees. */
export const privately = (content: string) => ({ content, flags: MessageFlags.Ephemeral as const });
