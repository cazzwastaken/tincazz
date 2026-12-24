import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  honeypotAlreadyNamed,
  honeypotRenamed,
} from '../src/features/honeypot/settings-command.js';
import { deletedExcerpt } from '../src/features/moderation/message-diff.js';
import { staffText } from '../src/features/moderation/staff-text.js';
import { markdownName, serverName } from '../src/features/ui/names.js';

/**
 * Discord's markdown escape, as its parser applies it before any other rule: a backslash before a
 * character that is not a letter, digit or space shows that character as text and starts no
 * markup. Returns what shows, and the offsets where an unescaped `<` (a mention, channel, role,
 * emoji, timestamp, `</command:id>`, `<id:...>` or `<https://...>` token) could start.
 */
function discordEscapes(text: string): { shown: string; liveAngles: number[] } {
  let shown = '';
  const liveAngles: number[] = [];
  const points = Array.from(text);
  for (let i = 0; i < points.length; i++) {
    const point = points[i] ?? '';
    const next = points[i + 1];
    if (point === '\\' && next !== undefined && !/[0-9A-Za-z\s]/u.test(next)) {
      shown += next;
      i++;
      continue;
    }
    if (point === '<') liveAngles.push(i);
    shown += point;
  }
  return { shown, liveAngles };
}

const tokens = [
  '<@123456789012345678>',
  '<@!123456789012345678>',
  '<@&123456789012345678>',
  '<#123456789012345678>',
  '<:pepe:123456789012345678>',
  '<a:pepe:123456789012345678>',
  '<t:0:R>',
  '</ban:123456789012345678>',
  '<id:customize>',
  '<https://evil.example>',
  '<3 cats',
];

const textish = fc
  .array(
    fc.oneof(
      fc.constantFrom(...tokens, '\\', '\\\\', '\\<', '<', '>', '*', '_', '~', '|', '`', '[', ']'),
      fc.constantFrom('(', ')', '#', '-', ' ', '\n', 'a', 'Z', '0', ':', '/', '@', '&', '.'),
    ),
    { maxLength: 40 },
  )
  .map((parts) => parts.join(''));

/**
 * Formatting a Discord message would still apply: an unescaped `_` or `*` (italic, bold, underline),
 * or an unescaped pair of `~` (strikethrough) or `|` (spoiler), or a backtick, once the escapes are
 * read.
 */
function liveFormatting(text: string): string[] {
  const live: string[] = [];
  const points = Array.from(text);
  for (let i = 0; i < points.length; i++) {
    const point = points[i] ?? '';
    const next = points[i + 1];
    if (point === '\\' && next !== undefined && !/[0-9A-Za-z\s]/u.test(next)) {
      i++;
      continue;
    }
    if (point === '_' || point === '*' || point === '`') live.push(point);
    if ((point === '~' || point === '|') && next === point) live.push(point + next);
  }
  return live;
}

/**
 * Text with emoji-like `<:` and `<a:` starts among formatting. Its one link ends at once at a `<`,
 * so no `_` or `*` is ever inside a link (where they stay as typed).
 */
const formattingAfterEmoji = fc
  .array(
    fc.constantFrom(
      '<:',
      '<a:',
      '<',
      ':',
      'x',
      '1',
      ' ',
      '_',
      '__',
      '___',
      '*',
      '**',
      '~~',
      '||',
      '>',
      'https://x.example/a<',
    ),
    { maxLength: 30 },
  )
  .map((parts) => parts.join(''));

/** The channel name a honeypot reply shows in bold (`**#name**`), without the bold markers. */
function channelName(reply: string): string {
  const name = /\*\*#(.*)\*\*\.$/su.exec(reply)?.[1];
  if (name === undefined) throw new Error(`no channel name in ${reply}`);
  return name;
}

describe('escaping `<` for Discord markdown', () => {
  it("leaves no live formatting after an emoji's `<:` or `<a:`", async () => {
    const forged = '<:x _italic_ __under__ ___both___ *b* ~~s~~ ||p||';
    for (const safe of [markdownName, serverName, staffText]) {
      expect(liveFormatting(safe(forged)), safe.name).toEqual([]);
      expect(liveFormatting(safe(`<a:y:1> ${forged}`)), safe.name).toEqual([]);
    }
    expect(staffText('<:x __added__')).toBe('\\<:x \\_\\_added\\_\\_');
    // runs of four, which `escapeMarkdown` alone leaves one of
    for (const run of ['____a____', '****a****'])
      expect(liveFormatting(staffText(run))).toEqual([]);
    // a link keeps its underscores, so it still works
    expect(staffText('see https://x.example/a_b*c* now')).toBe('see https://x.example/a_b*c* now');
    // and ends at a `<`, as Discord's own link does
    for (const raw of ['https://x.example/a<__x__', 'https://x.example/a<:e:1>__x__ **y**']) {
      expect(liveFormatting(staffText(raw)), raw).toEqual([]);
    }
    expect(liveFormatting(deletedExcerpt(forged))).toEqual([]);
    expect(liveFormatting(deletedExcerpt('____a____ ****b****'))).toEqual([]);
    expect(liveFormatting(channelName(honeypotRenamed('70', '____a____')))).toEqual([]);
    await fc.assert(
      fc.property(formattingAfterEmoji, (raw) => {
        for (const safe of [markdownName, serverName, staffText, deletedExcerpt]) {
          expect(liveFormatting(safe(raw))).toEqual([]);
          expect(discordEscapes(safe(raw)).liveAngles).toEqual([]);
        }
        expect(discordEscapes(staffText(raw)).shown).toBe(raw);
        for (const reply of [honeypotAlreadyNamed(raw), honeypotRenamed('70', raw)]) {
          expect(liveFormatting(channelName(reply))).toEqual([]);
        }
      }),
    );
  });

  it('shows every token form as text, never as markup', () => {
    for (const token of tokens) {
      for (const safe of [markdownName, serverName, staffText]) {
        const out = safe(`x ${token} y`);
        expect(discordEscapes(out).liveAngles).toEqual([]);
      }
      expect(discordEscapes(staffText(token)).shown).toBe(token);
    }
  });

  it('keeps `<3` as typed', () => {
    expect(markdownName('I <3 cats')).toBe('I \\<3 cats');
    expect(discordEscapes(markdownName('I <3 cats')).shown).toBe('I <3 cats');
    expect(discordEscapes(staffText('spam <3')).shown).toBe('spam <3');
  });

  it('never lets a backslash in the text un-escape a `<`', () => {
    for (const raw of ['\\<@1>', '\\\\<@1>', 'a\\', '\\']) {
      expect(discordEscapes(markdownName(`x ${raw}`)).liveAngles).toEqual([]);
      expect(discordEscapes(staffText(raw)).liveAngles).toEqual([]);
    }
    expect(discordEscapes(staffText('\\<@1>')).shown).toBe('\\<@1>');
  });

  it('leaves no live `<` in any name or staff text, and staff text shows as typed', async () => {
    await fc.assert(
      fc.property(textish, (raw) => {
        expect(discordEscapes(markdownName(raw)).liveAngles).toEqual([]);
        const staff = discordEscapes(staffText(raw));
        expect(staff.liveAngles).toEqual([]);
        expect(staff.shown).toBe(raw);
      }),
    );
  });
});
