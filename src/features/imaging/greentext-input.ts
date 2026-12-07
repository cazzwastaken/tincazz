import { cleanMessageText, type MentionNames } from './text.js';

/** Discord text as anonymous greentext: spoilers stay hidden and each story line gets one `>`. */
export function greentextText(raw: string, names: MentionNames): string {
  return cleanMessageText(raw, names)
    .map(({ text, spoiler }) => (spoiler ? text.replace(/\S/gu, '█') : text))
    .join('')
    .split('\n')
    .map((line) => {
      const text = line.trim().replace(/^(?:>\s*)+/u, '');
      return text ? `>${text}` : '';
    })
    .join('\n')
    .trim();
}
