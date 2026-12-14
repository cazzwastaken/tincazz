import { escapeMarkdown } from 'discord.js';

/** Longest name, in graphemes, a social card or line uses; longer names are cut. */
export const nameGraphemes = 32;

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/** The user-perceived characters of `text`, so an emoji or an accented letter is never split. */
export function graphemes(text: string): string[] {
  return Array.from(segmenter.segment(text), (part) => part.segment);
}

/** ZWNJ, ZWJ and tag characters join emoji (and letters) and stay; other invisibles go. */
function joins(char: string): boolean {
  const code = char.codePointAt(0) ?? 0;
  return code === 0x200c || code === 0x200d || (code >= 0xe0020 && code <= 0xe007f);
}

// Characters that draw as nothing but are not whitespace or format characters (Hangul fillers,
// the blank braille pattern, the Mongolian vowel separator, the musical symbol null notehead):
// treated as spaces.
const blanks = /[\u115F\u1160\u180E\u2800\u3164\uFFA0\u{1D159}]/gu;

/**
 * Whether `text` has something visible: not only spaces, joiners, marks, variation selectors or
 * other default-ignorable code points (unassigned ones such as U+2065, U+FFF0 or U+E0080 too).
 * Only this check skips them: the name itself keeps them, as VS16, ZWJ and tags build emoji.
 */
function visible(text: string): boolean {
  return text.replace(/[\s\p{Cf}\p{M}\p{Default_Ignorable_Code_Point}]/gu, '').length > 0;
}

/**
 * A display name as one clean line: control characters and invisible format characters (bidi
 * overrides and the like) removed, blank characters and whitespace collapsed, cut to
 * `nameGraphemes`. `someone` when nothing visible is left, so never empty.
 */
export function cleanDisplayName(name: string): string {
  const flat = name
    .replace(/\p{Cc}|\p{Cf}/gu, (char) => (joins(char) ? char : ' '))
    .replace(blanks, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const parts = graphemes(flat);
  const cut = parts.length > nameGraphemes ? parts.slice(0, nameGraphemes).join('').trim() : flat;
  return visible(cut) ? cut : 'someone';
}

const zwsp = '\u200b';

/**
 * A cleaned name made safe for message text: markdown and masked links escaped, `<` replaced (no
 * mention, channel, emoji, timestamp or `<id:...>` markup renders; mentions are also suppressed
 * when sent) and links broken with a zero-width space (`://`, `](`, and `domain.tld/` such as an
 * invite), so the bot never posts a link or an invite embed in its own voice.
 */
export function markdownName(name: string): string {
  return escapeMarkdown(cleanDisplayName(name).replaceAll('<', '‹'), { maskedLink: true })
    .replaceAll('](', `]${zwsp}(`)
    .replaceAll('://', `:${zwsp}//`)
    .replace(/(\.\p{L}{2,})\//gu, `$1${zwsp}/`);
}

/** What `displayNameOf` reads from a member: a cached `GuildMember` or a raw API member. */
export type MemberLike = { displayName?: string; nick?: string | null } | null | undefined;

/** What `displayNameOf` reads from a user. */
export interface UserLike {
  username: string;
  globalName?: string | null;
}

/**
 * The name people see: the server nickname (a `GuildMember`'s `displayName`, or a raw API
 * member's `nick` when the bot is not in the server), then the global display name, then the
 * username.
 */
export function displayNameOf(user: UserLike, member?: MemberLike): string {
  if (member && typeof member.displayName === 'string' && member.displayName.length > 0) {
    return member.displayName;
  }
  if (member?.nick) return member.nick;
  return user.globalName || user.username;
}
