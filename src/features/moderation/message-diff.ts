import { escapeMarkdown } from 'discord.js';
import { staffText } from './staff-text.js';

export const excerptLimit = 240;

function sanitizeMessageExcerpt(raw: string): { text: string; empty: boolean } {
  const safe = raw
    .replace(/[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]+/gu, ' ')
    .replaceAll('\\', '∖')
    .replaceAll('`', 'ˋ')
    .replace(/\b(?:(?:https?|ftp|discord):\/\/|www\.)[^\s<>|]+|@/giu, (part) =>
      part === '@' ? '＠' : part,
    )
    .replaceAll('>', '›')
    .trim();
  const text =
    safe.length > excerptLimit
      ? `${safe.slice(0, excerptLimit).replace(/\p{Surrogate}$/u, '')}…`
      : safe;
  return { text: text || '(no text)', empty: safe.length === 0 };
}

/** Bounds and neutralizes untrusted message text before adding any Markdown of our own. */
export function safeMessageExcerpt(raw: string): string {
  return sanitizeMessageExcerpt(raw).text;
}

/**
 * A deleted message's text as plain literal text on a card: bounded and neutralized, then every
 * Markdown construct escaped, including the ones only at a line start (headings, lists, subtext)
 * and masked links, which would otherwise hide where a link really goes.
 */
export function deletedExcerpt(raw: string): string {
  return escapeMarkdown(safeMessageExcerpt(raw), {
    heading: true,
    bulletedList: true,
    numberedList: true,
    maskedLink: true,
  }).replace(/^-#/u, '\\-#');
}

interface DiffPart {
  text: string;
  whitespace: boolean;
  same: boolean;
}

function parts(text: string): DiffPart[] {
  return text
    .split(/(\s+)/u)
    .filter(Boolean)
    .map((text) => ({
      text,
      whitespace: /^\s+$/u.test(text),
      same: false,
    }));
}

function equal(a: DiffPart | undefined, b: DiffPart | undefined): boolean {
  if (!a || !b) return false;
  return a.whitespace && b.whitespace ? true : a.text === b.text;
}

/** Longest common subsequence; each side is capped at 240 code units before diffing. */
function markUnchanged(before: DiffPart[], after: DiffPart[]): void {
  const rows = before.length + 1;
  const columns = after.length + 1;
  const lengths: number[] = new Array<number>(rows * columns).fill(0);
  const at = (left: number, right: number) => lengths[left * columns + right] ?? 0;
  for (let left = before.length - 1; left >= 0; left--) {
    for (let right = after.length - 1; right >= 0; right--) {
      lengths[left * columns + right] = equal(before[left], after[right])
        ? at(left + 1, right + 1) + 1
        : Math.max(at(left + 1, right), at(left, right + 1));
    }
  }
  let left = 0;
  let right = 0;
  while (left < before.length && right < after.length) {
    if (equal(before[left], after[right])) {
      const beforePart = before[left];
      const afterPart = after[right];
      if (beforePart) beforePart.same = true;
      if (afterPart) afterPart.same = true;
      left++;
      right++;
    } else if (at(left + 1, right) >= at(left, right + 1)) {
      left++;
    } else {
      right++;
    }
  }
}

function render(parts: DiffPart[], marker: '~~' | '__'): string {
  return parts
    .map(({ text, whitespace, same }) => {
      const safe = staffText(text);
      return !same && !whitespace ? `${marker}${safe}${marker}` : safe;
    })
    .join('');
}

/** Discord-native edit highlighting: removed words struck through, added words underlined. */
export function highlightMessageEdit(
  rawBefore: string,
  rawAfter: string,
): { before: string; after: string } {
  const before = sanitizeMessageExcerpt(rawBefore);
  const after = sanitizeMessageExcerpt(rawAfter);
  if (before.empty || after.empty) {
    const beforeParts = parts(before.text);
    const afterParts = parts(after.text);
    return {
      before: before.empty ? before.text : render(beforeParts, '~~'),
      after: after.empty ? after.text : render(afterParts, '__'),
    };
  }
  const beforeParts = parts(before.text);
  const afterParts = parts(after.text);
  markUnchanged(beforeParts, afterParts);
  return { before: render(beforeParts, '~~'), after: render(afterParts, '__') };
}
