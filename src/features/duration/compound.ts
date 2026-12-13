import type { DurationRules } from './parse.js';

/**
 * Reads a sum of number and unit parts, such as `1h30m`, `1h 30m` or `2d 4h`, case-insensitively.
 * Each unit family (seconds, minutes, ...) may appear once, so `1h 60min` and `1h1h` are refused,
 * and the total must lie within the rules' bounds. Returns null when the text does not match.
 */
export function parseCompoundDuration(text: string, rules: DurationRules): number | null {
  if (rules.maxLength !== undefined && text.length > rules.maxLength) return null;
  const digits = rules.maxDigits === undefined ? '+' : `{1,${rules.maxDigits}}`;
  const part = new RegExp(`^\\s*(\\d${digits})\\s*([a-z]+)`);
  let rest = text.trim().toLowerCase();
  if (rest === '') return null;
  const families = new Set<number>();
  let total = 0;
  while (rest !== '') {
    const match = part.exec(rest);
    const unit = match?.[2] === undefined ? undefined : rules.units[match[2]];
    if (!match?.[1] || unit === undefined || families.has(unit)) return null;
    families.add(unit);
    total += Number(match[1]) * unit;
    rest = rest.slice(match[0].length);
  }
  return total >= rules.minMs && total <= rules.maxMs ? total : null;
}

const gluedWord = /^(\d+[a-z]+)+$/;

/**
 * Splits a leading compound duration off a text, such as `2d 4h stretch` into 2 days 4 hours and
 * `stretch`. Only whole words made of number and unit parts (`1h`, `2d4h`) are taken, so `30 min`
 * stays in the rest. Takes the most words that still parse. Returns null when no leading words do.
 */
export function splitDurationPrefix(
  text: string,
  rules: DurationRules,
): { ms: number; rest: string } | null {
  const words = [...text.matchAll(/\S+/g)];
  let glued = 0;
  while (glued < words.length && gluedWord.test((words[glued]?.[0] ?? '').toLowerCase())) glued++;
  for (let count = glued; count >= 1; count--) {
    const joined = words
      .slice(0, count)
      .map((word) => word[0])
      .join(' ');
    const ms = parseCompoundDuration(joined, rules);
    if (ms === null) continue;
    const last = words[count - 1];
    const end = (last?.index ?? 0) + (last?.[0].length ?? 0);
    return { ms, rest: text.slice(end).trim() };
  }
  return null;
}
