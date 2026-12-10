/**
 * A hard-coded filter for what the model says. The prompt already forbids slurs, but the model
 * is uncensored and does not always obey, so every answer is censored before it is posted or
 * remembered. It is a floor, not a moderation system: it catches the common slurs, their plurals
 * and the usual disguises (leetspeak, stretched letters, dots or dashes between letters,
 * invisible characters), and nothing else. Add a word by adding a stem to `stems`.
 */

/** Letters that stand in for others when someone disguises a word. */
const lookalikes: Record<string, string> = {
  a: 'a@4',
  e: 'e3',
  g: 'gq9',
  i: 'i1!|l',
  o: 'o0',
  s: 's$5z',
  t: 't7+',
  u: 'uv',
};

/** What may sit between two letters of a disguised word: dots, dashes, stars, invisible marks. */
const gap = String.raw`[._*\-\p{Cf}]*`;

/** Lower-case stems. A stem also matches with a trailing `s`, `z` or `es`. */
const stems = [
  'nigger',
  'nigga',
  'niggah',
  'nigguh',
  'niqqa',
  'niglet',
  'faggot',
  'fagot',
  'fag',
  'kike',
  'chink',
  'gook',
  'spic',
  'wetback',
  'beaner',
  'coon',
  'jigaboo',
  'porchmonkey',
  'towelhead',
  'raghead',
  'sandnigger',
  'paki',
  'tranny',
  'shemale',
  'retard',
  'retarded',
  'dyke',
  'zipperhead',
  'gypsy',
] as const;

function letter(char: string): string {
  const set = (lookalikes[char] ?? char).replace(/[\\\]^-]/g, '\\$&');
  return `[${set}]+`;
}

function stemPattern(stem: string): string {
  return Array.from(stem).map(letter).join(gap);
}

/** Not preceded or followed by a letter or number, so "raccoon" and "Pakistan" are left alone. */
const filter = new RegExp(
  String.raw`(?<![\p{L}\p{N}])(?:${stems.map(stemPattern).join('|')})(?:${gap}(?:e?s|z))?(?![\p{L}\p{N}])`,
  'giu',
);

/** What a censored word becomes: a block per character, so the length still reads. */
const blockChar = '█';

export interface Censored {
  text: string;
  /** How many words were replaced. */
  count: number;
}

/** Replaces every filtered word with blocks. The text is returned unchanged when none match. */
export function censor(text: string): Censored {
  let count = 0;
  const censored = text.replace(filter, (match) => {
    count += 1;
    const visible = Array.from(match.replace(/\p{Cf}/gu, '')).length;
    return blockChar.repeat(Math.min(Math.max(visible, 3), 12));
  });
  return { text: censored, count };
}
