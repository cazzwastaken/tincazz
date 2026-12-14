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

/**
 * A display name as one clean line: control characters and invisible format characters (bidi
 * overrides and the like) removed, whitespace collapsed, cut to `nameGraphemes`. Never empty.
 */
export function cleanDisplayName(name: string): string {
  const flat = name
    .replace(/\p{Cc}|\p{Cf}/gu, (char) => (joins(char) ? char : ' '))
    .replace(/\s+/g, ' ')
    .trim();
  const parts = graphemes(flat);
  const cut = parts.length > nameGraphemes ? parts.slice(0, nameGraphemes).join('').trim() : flat;
  return cut.length > 0 ? cut : 'someone';
}

/**
 * A cleaned name made safe for message text: markdown escaped, and anything that Discord would
 * turn into a mention, channel, emoji or timestamp broken with a zero-width space (mentions are
 * also suppressed when sent, this only keeps the text as written).
 */
export function markdownName(name: string): string {
  return escapeMarkdown(cleanDisplayName(name)).replace(/<(?=[@#:/]|a:|t:)/g, '<​');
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
