import { escapeMarkdown } from 'discord.js';

/**
 * Staff-written text (a case reason, a note, an AutoMod rule name, a server name on a staff card)
 * made safe to show inside a message: Markdown and masked links are escaped and `<` is replaced,
 * so no mention, channel, emoji or timestamp markup renders. Mentions never ping anyway
 * (`allowedMentions`). Bare links and invites still work: a server name in a DM to a member goes
 * through `serverName` (`ui/names.ts`) instead.
 */
export function staffText(text: string): string {
  return escapeMarkdown(text.replaceAll('<', '‹'), { maskedLink: true });
}

// Control characters except line breaks and tabs, plus format characters that can hide or
// reorder text on cards.
const invisible = /[^\P{Cc}\n\t]|[\p{Bidi_Control}\u00AD\u200B-\u200F\u2060-\u2064\uFEFF]/gu;

/** Normalise and bound untrusted text before storing it; render it with `staffText`. */
export function plainText(raw: string, max: number): string {
  const text = raw
    .replace(/\r\n?|[\u2028\u2029]/gu, '\n')
    .replace(invisible, '')
    .replace(/\t/gu, ' ')
    .replace(/ {2,}/gu, ' ')
    .replace(/ *\n */gu, '\n')
    .replace(/\n{3,}/gu, '\n\n')
    .trim();
  // By code point, so a cut never leaves half a surrogate pair.
  const points = Array.from(text);
  return points.length > max ? points.slice(0, max).join('').trimEnd() : text;
}
