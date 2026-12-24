import { ComponentType, type ContainerBuilder } from 'discord.js';
import { accents, card, serverName } from '../ui/index.js';
import type { DeleterFact } from './log-tamper-deleter.js';
import { type LogTamperDestination, logTamperLimits } from './log-tamper-ports.js';
import { plainText } from './staff-text.js';

/** The text of a deleted message, and whether it was known at all. */
export interface DeletedText {
  /** False when the message was not cached, so its text is not known at all. */
  available: boolean;
  text: string;
}

/** The text of every text display in a component tree, which is what a card is made of. */
function cardText(components: unknown): string {
  const parts: string[] = [];
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    if (!node || typeof node !== 'object') return;
    const record = node as { type?: unknown; content?: unknown; components?: unknown };
    if (record.type === ComponentType.TextDisplay && typeof record.content === 'string') {
      parts.push(record.content);
    }
    if (record.components !== undefined) walk(record.components);
  };
  walk(components);
  return parts.join('\n');
}

/** The text of a deleted message: its own content, or the text of the card it carried. */
export function deletedText(message: {
  content?: string | null | undefined;
  components?: unknown;
  partial?: boolean | undefined;
}): DeletedText {
  const content = typeof message.content === 'string' ? message.content : '';
  const card = cardText(message.components);
  const text = [content, card]
    .filter((part) => part.trim() !== '')
    .join('\n')
    .trim();
  if (!text) return { available: message.partial !== true, text: '' };
  return { available: true, text };
}

export const who = (userId: string) => `<@${userId}>`;

export function deleterText(fact: DeleterFact): string {
  switch (fact.reason) {
    case 'known':
      return fact.executorId ? who(fact.executorId) : 'Unknown';
    case 'unreadable':
      return "Unknown (Tincazz cannot read this server's audit log)";
    case 'ambiguous':
      return 'Unknown (the audit log names more than one person)';
    case 'contested':
      return 'Unknown (the audit log cannot tell this delete from another by the same author)';
    case 'no-executor':
      return 'Unknown (the audit log entry names nobody)';
    default:
      return 'Unknown (no matching audit log entry)';
  }
}

const fenceOpen = '```\n';
const fenceClose = '\n```';

/**
 * The deleted text as a code block: shown as typed, so nothing in it renders (a forged heading,
 * `**Deleted by:**` line, mention or masked link would otherwise read as the bot's own words in a
 * DM to every admin). A zero-width space follows every backtick, so no run of them can close the
 * fence. Cut to `limit` code points, and short enough that the whole block takes at most `room`
 * UTF-16 units, so the text is cut rather than the card's closing fence and link.
 */
export function excerpt(text: string, limit: number, room = Number.POSITIVE_INFINITY): string {
  const points = Array.from(plainText(text, limit + 1));
  const space = room - fenceOpen.length - fenceClose.length - 1;
  let body = '';
  let cut = points.length > limit;
  for (const [index, point] of points.entries()) {
    const shown = point === '`' ? '`\u200B' : point;
    if (index >= limit || body.length + shown.length > space) {
      cut = true;
      break;
    }
    body += shown;
  }
  return `${fenceOpen}${body}${cut ? '…' : ''}${fenceClose}`;
}

export function clip(text: string): string {
  if (text.length <= logTamperLimits.maxCardLength) return text;
  const cutoff = logTamperLimits.maxCardLength - 1;
  const last = text.charCodeAt(cutoff - 1);
  const end = last >= 0xd800 && last <= 0xdbff ? cutoff - 1 : cutoff;
  return `${text.slice(0, end)}…`;
}

interface AlertFacts {
  guildId: string;
  guildName: string;
  destinations: LogTamperDestination[];
  channelId: string;
  authorId?: string | undefined;
  deleter: DeleterFact;
  deletedAt: number;
}

function header(facts: AlertFacts, title: string): string[] {
  const kinds = facts.destinations
    .map(({ kind }) => kind)
    .sort()
    .join(', ');
  return [
    `### ${title}`,
    `**Server:** ${serverName(facts.guildName)}`,
    `**Log route:** ${kinds} — <#${facts.channelId}>`,
    `**Deleted by:** ${deleterText(facts.deleter)}`,
    `**Deleted at:** <t:${Math.floor(facts.deletedAt / 1000)}:F>`,
  ];
}

export const channelLink = (facts: Pick<AlertFacts, 'guildId' | 'channelId'>) =>
  `[Open log channel](https://discord.com/channels/${facts.guildId}/${facts.channelId})`;

/** The DM card for one deleted message. */
export function singleAlertCard(facts: AlertFacts, content: DeletedText): ContainerBuilder {
  const lines = [
    ...header(facts, 'Log channel message deleted'),
    `**Original author:** ${facts.authorId ? who(facts.authorId) : 'Unknown (the message was not cached)'}`,
    '**Deleted content:**',
  ];
  const link = channelLink(facts);
  if (!content.available) {
    lines.push('Not available (the deleted message was not cached).');
  } else if (!content.text) {
    lines.push('(no text)');
  } else {
    // what the rest of the card leaves, with the line breaks around the excerpt
    const room = logTamperLimits.maxCardLength - lines.join('\n').length - link.length - 2;
    lines.push(excerpt(content.text, logTamperLimits.singleDetailLength, room));
  }
  lines.push(link);
  return card(accents.error, clip(lines.join('\n')));
}

/** The DM card for a bulk deletion: one alert for the whole batch. */
export function bulkAlertCard(
  facts: AlertFacts,
  count: number,
  details: { authorId?: string | undefined; content: DeletedText }[],
): ContainerBuilder {
  const lines = [
    ...header(facts, 'Log channel messages deleted'),
    `**Messages deleted:** ${count}`,
  ];
  const shown = details.slice(0, logTamperLimits.maxBulkDetails);
  if (shown.length > 0) {
    lines.push(`**Deleted content (showing ${shown.length} of ${count}):**`);
    for (const [index, detail] of shown.entries()) {
      const author = detail.authorId ? who(detail.authorId) : 'author unknown';
      const text = !detail.content.available
        ? 'not available'
        : detail.content.text
          ? excerpt(detail.content.text, logTamperLimits.bulkDetailLength)
          : '(no text)';
      lines.push(`**${index + 1}.** ${author}\n${text}`);
    }
  }
  lines.push(channelLink(facts));
  return card(accents.error, clip(lines.join('\n')));
}
