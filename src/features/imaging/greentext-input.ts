import { cleanMessageText, noMentionNames } from './text.js';

/** Anonymous greentext: don't resolve names for an audience that may not know them. */
export function greentextText(raw: string, omitUrl?: string): string {
  return cleanMessageText(raw, noMentionNames, omitUrl)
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
