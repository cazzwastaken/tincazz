import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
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

describe('escaping `<` for Discord markdown', () => {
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

  it('leaves no live `<` in any name or staff text, and staff text shows as typed', () => {
    fc.assert(
      fc.property(textish, (raw) => {
        expect(discordEscapes(markdownName(raw)).liveAngles).toEqual([]);
        const staff = discordEscapes(staffText(raw));
        expect(staff.liveAngles).toEqual([]);
        expect(staff.shown).toBe(raw);
      }),
    );
  });
});
