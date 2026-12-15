/** Longest name, in graphemes, a social card or line uses by default; longer names are cut. */
export const nameGraphemes = 32;

/** How a name is cleaned: its longest length in graphemes, and what stands in for a blank one. */
export interface NameOptions {
  /** Defaults to `nameGraphemes`. */
  maxGraphemes?: number;
  /** Defaults to `someone`. */
  fallback?: string;
}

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
 * `maxGraphemes` (`nameGraphemes`). The fallback (`someone`) when nothing visible is left, so
 * never empty.
 */
export function cleanDisplayName(
  name: string,
  { maxGraphemes = nameGraphemes, fallback = 'someone' }: NameOptions = {},
): string {
  const flat = name
    .replace(/\p{Cc}|\p{Cf}/gu, (char) => (joins(char) ? char : ' '))
    .replace(blanks, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const parts = graphemes(flat);
  const cut = parts.length > maxGraphemes ? parts.slice(0, maxGraphemes).join('').trim() : flat;
  return visible(cut) ? cut : fallback;
}

const zwsp = '\u200b';

// Every character Discord markdown reads in a one-line name: the backslash itself, emphasis,
// strikethrough, spoilers, code, the brackets of a masked link, and `<`, which starts every
// mention, channel, emoji, timestamp, `</command:id>`, `<id:...>` and `<https://...>` token.
// Discord's escape rule runs before all of those and hides a backslash in front of any
// punctuation, so `\<3` shows as `<3`, and escaping a character that would not have formatted
// shows nothing.
const markdownChars = /[\\*_~|`[\]<]/g;

/**
 * A cleaned name (`cleanDisplayName`, with the same options) made safe for message text, in any
 * text the bot sends in its own voice (a social line, a DM naming a server: see `serverName`):
 * links broken with a
 * zero-width space (`://`, `](`, and `domain.tld/` such as an invite), so the bot never posts a
 * link or an invite embed in its own voice, then every markdown character escaped, `<` included
 * (no mention, channel, emoji, timestamp or `<id:...>` markup renders, while `<3` still shows as
 * typed; mentions are also suppressed when sent). Links are
 * broken first: `discord.js`'s `escapeMarkdown` leaves `_` inside a URL alone, so `https://_x_`
 * would come out italic once broken.
 *
 * The result is safe inside a line, not at its start (`# `, `> `, `-# ` and list markers pass
 * through): message templates never start a line with a name.
 */
export function markdownName(name: string, options?: NameOptions): string {
  return cleanDisplayName(name, options)
    .replaceAll('](', `]${zwsp}(`)
    .replaceAll('://', `:${zwsp}//`)
    .replace(/(\.\p{L}{2,})\//gu, `$1${zwsp}/`)
    .replace(markdownChars, '\\$&');
}

/** Discord's longest server name, in characters: a server name is never cut shorter. */
const serverNameMax = 100;

/**
 * A server name for text in the bot's voice to a member (a DM saying what happened in that
 * server): `markdownName` with Discord's 100-character limit and `the server` for a name with
 * nothing visible, so a server named `discord.gg/...`, `https://...`, `[x](...)` or `<@&...>`
 * shows as text, never as a link, an invite, mention markup or formatting.
 */
export function serverName(name: string): string {
  return markdownName(name, { maxGraphemes: serverNameMax, fallback: 'the server' });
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
