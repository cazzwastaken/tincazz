import { MessageFlags } from 'discord.js';
import type { ReplyOptions } from './reply-options.js';

/**
 * A reply as the payload of an edit. An edit only changes what it names, so the parts a plain
 * answer, an embed answer and an attached answer do not share are reset explicitly: no leftover
 * embed under a new text, no old file beside a new answer. The flags are always sent too, so a plain
 * answer keeps its "no link previews" flag (an interaction edit included) and an embed answer
 * clears it.
 */
export function editPayload(options: ReplyOptions) {
  return {
    content: options.content ?? '',
    embeds: options.embeds ?? [],
    files: options.files ?? [],
    attachments: [],
    components: options.components ?? [],
    allowedMentions: options.allowedMentions,
    flags: options.flags ?? 0,
  };
}

/** A reply only the person who used a menu or button sees. */
export const privately = (content: string) => ({ content, flags: MessageFlags.Ephemeral as const });
