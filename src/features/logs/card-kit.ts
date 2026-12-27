import type { ContainerBuilder } from 'discord.js';
import { card, markdownName } from '../ui/index.js';

export function build(
  accent: number,
  title: string,
  lines: readonly string[],
  now: number,
): ContainerBuilder {
  const time = `-# <t:${Math.floor(now / 1000)}:f>`;
  const text = [`### ${title}`, ...lines, time].join('\n');
  const maxLength = 4000;
  if (text.length <= maxLength) return card(accent, text);
  const cutoff = maxLength - time.length - 2;
  const last = text.charCodeAt(cutoff - 1);
  // Don't cut a surrogate pair in half.
  const end = last >= 0xd800 && last <= 0xdbff ? cutoff - 1 : cutoff;
  return card(accent, `${text.slice(0, end)}…\n${time}`);
}

export const mention = (id: string) => `<@${id}>`;
/** The first `max` users as mentions, then how many more there are. */
export function mentionList(ids: readonly string[], max: number): string {
  const named = ids.slice(0, max).map(mention).join(' ');
  return ids.length > max ? `${named} and ${ids.length - max} more` : named;
}
/** A user both ways: the mention reads well, the ID survives a departed or uncached user. */
export const who = (id: string) => `<@${id}> · \`${id}\``;
/** A channel name (Discord's longest: 100) inside bold text, so no run of `_` turns it italic. */
export const channelText = (name: string) => markdownName(name, { maxGraphemes: 100 });
export const plural = (count: number, one: string, many = `${one}s`) =>
  `${count.toLocaleString('en-US')} ${count === 1 ? one : many}`;
export const time = (ms: number) => `<t:${Math.floor(ms / 1000)}:f>`;

/** Error text has no length limit, and a card does. */
export const short = (text: string) => (text.length > 100 ? `${text.slice(0, 99)}…` : text);
