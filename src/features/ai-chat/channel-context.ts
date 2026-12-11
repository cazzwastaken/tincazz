import { aiChat } from './config.js';

/** The parts of a channel message the feature reads. */
export interface RecentMessage {
  content: string;
  createdTimestamp?: number | null;
  author: { id: string; bot?: boolean; username?: string | null; displayName?: string | null };
  member?: { displayName?: string | null } | null;
  webhookId?: string | null;
  system?: boolean;
  attachments?: { size?: number };
}

/** Triple quotes fence the data blocks of the prompt, so text inside one must not contain them. */
export const defang = (text: string) => text.replace(/"{3,}/g, "'''");

const oneLine = (text: string, max: number) =>
  Array.from(text.replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim())
    .slice(0, max)
    .join('');

/**
 * Whether a question is about the conversation itself ("summarize the last hour", "what are they
 * arguing about", "who said that"). Only these fetch the channel's recent messages, so a
 * plain question sends nobody's chat anywhere.
 */
export function wantsChannelContext(question: string): boolean {
  return channelContextPatterns.some((pattern) => pattern.test(question));
}

const channelContextPatterns: readonly RegExp[] = [
  /\b(summari[sz]e|summary|recap|catch me up|tl;?dr)\b/i,
  /\bwhat(?:'s|s| is| are| were| was)?\s+(?:everyone|everybody|they|people|we|you guys|y'all|you all|the (?:chat|convo|conversation|channel|argument|debate|drama|fight))\s+(?:talking|arguing|saying|discussing|fighting|on about)/i,
  /\bwhat(?:'s|s| is) (?:going on|happening) (?:in|here|right now)\b/i,
  /\b(?:this|the|that) (?:chat|conversation|convo|discussion)\s*(?:$|[?.!,]| (?:so far|about|here|above|right now|earlier))/i,
  /\b(?:messages? above|said above|from above|scroll up|last (?:\d+ )?messages?|just (?:said|sent|posted|wrote))\b/i,
  /\bwho (?:said|wrote|posted|sent) (?:that|this|it)\b/i,
  /\bwhat did (?:he|she|they) (?:say|mean|write|post)\b/i,
];

/**
 * The channel's recent messages as a data block: oldest first, one line each, the newest ones that
 * fit the character budget. Bots (other than this one), webhooks and system messages are left out,
 * since they are not the conversation. Undefined when nothing is left.
 */
export function formatRecentMessages(
  messages: Iterable<RecentMessage>,
  botId: string,
): string | undefined {
  const sorted = [...messages]
    .filter((m) => !m.system && !m.webhookId && (!m.author.bot || m.author.id === botId))
    .sort((a, b) => (a.createdTimestamp ?? 0) - (b.createdTimestamp ?? 0));
  const lines: string[] = [];
  let chars = 0;
  for (const m of sorted.reverse()) {
    const name = defang(
      oneLine(
        m.member?.displayName ?? m.author.displayName ?? m.author.username ?? m.author.id,
        40,
      ),
    );
    const attached = (m.attachments?.size ?? 0) > 0 ? '[attachment]' : '';
    const text = defang(oneLine(m.content, aiChat.channelContext.maxLineChars));
    if (text === '' && attached === '') continue;
    const line = `${name}${m.author.id === botId ? ' (you)' : ''}: ${[text, attached].filter(Boolean).join(' ')}`;
    if (chars + line.length + 1 > aiChat.channelContext.maxChars) break;
    lines.push(line);
    chars += line.length + 1;
  }
  if (lines.length === 0) return undefined;
  return `${aiChat.channelContext.intro}\n"""\n${lines.reverse().join('\n')}\n"""`;
}
