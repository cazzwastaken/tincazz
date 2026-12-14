import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  effectNames,
  isEffectName,
  mentionPrefixed,
  parseEffectArgs,
  parsePetpetArgs,
  parseTopBottomArgs,
  topBottomSplitIndex,
} from '../src/features/imaging/index.js';

const effect = fc.constantFrom(...effectNames);
const userId = fc.stringMatching(/^[0-9]{17,20}$/);
const url = fc.stringMatching(/^[a-z0-9_-]{1,30}$/).map((p) => `https://media.tenor.com/${p}.gif`);
/** Text without a lone pipe; whole `||spoiler||` words are allowed. */
const side = fc
  .array(
    fc.oneof(
      fc.stringMatching(/^[^|\s]{1,8}$/),
      fc.stringMatching(/^[^|\s]{1,8}$/).map((w) => `||${w}||`),
    ),
    { maxLength: 6 },
  )
  .map((words) => words.join(' '));

describe('effect args fuzz', () => {
  it('never throws on any string', () => {
    fc.assert(
      fc.property(fc.string({ unit: 'binary' }), effect, fc.boolean(), (x, e, alias) => {
        parseEffectArgs(x, alias ? e : undefined);
        parseTopBottomArgs(x);
        parseTopBottomArgs(x, { requireTop: true });
        parsePetpetArgs(x);
      }),
    );
  });

  it('parses an effect with an optional source in any order and case', () => {
    fc.assert(
      fc.property(
        effect,
        fc.option(url, { nil: undefined }),
        fc.option(userId, { nil: undefined }),
        fc.boolean(),
        fc.boolean(),
        (e, link, user, upper, swap) => {
          const words = [upper ? e.toUpperCase() : e];
          if (link) words.push(`<${link}>`);
          if (user) words.push(`<@${user}>`);
          if (swap) words.reverse();
          const expected: Record<string, string> = { effect: e };
          if (link) expected.url = link;
          if (user) expected.userId = user;
          expect(parseEffectArgs(` ${words.join('  ')} `)).toEqual(expected);
        },
      ),
    );
  });

  it('an alias takes no effect name, and a missing or repeated one is a usage error', () => {
    fc.assert(
      fc.property(effect, effect, (alias, other) => {
        expect(parseEffectArgs('', alias)).toEqual({ effect: alias });
        expect(parseEffectArgs(other, alias)).toEqual({ error: 'usage' });
        expect(parseEffectArgs(`${alias} ${other}`)).toEqual({ error: 'usage' });
        expect(parseEffectArgs('')).toEqual({ error: 'usage' });
      }),
    );
  });

  it('unknown words are a usage error', () => {
    fc.assert(
      fc.property(
        effect,
        fc.stringMatching(/^[a-z]{1,12}$/).filter((w) => !isEffectName(w)),
        (e, word) => {
          expect(parseEffectArgs(`${e} ${word}`)).toEqual({ error: 'usage' });
        },
      ),
    );
  });

  it('top and bottom split on the first lone pipe, never inside a spoiler', () => {
    fc.assert(
      fc.property(side, side, fc.option(url, { nil: undefined }), (top, bottom, link) => {
        const text = `${link ? `${link} ` : ''}${top} | ${bottom}`;
        const parsed = parseTopBottomArgs(text);
        if (!top.trim() && !bottom.trim()) {
          expect(parsed).toEqual({ error: 'usage' });
          return;
        }
        const expected: Record<string, string> = { top: top.trim(), bottom: bottom.trim() };
        if (link) expected.url = link;
        expect(parsed).toEqual(expected);
        if (!top.trim()) {
          expect(parseTopBottomArgs(text, { requireTop: true })).toEqual({ error: 'usage' });
        }
      }),
    );
  });

  it('petpet takes nothing, one link or one user', () => {
    fc.assert(
      fc.property(url, userId, fc.constantFrom('', '<@', '<@!'), (link, user, open) => {
        const token = open ? `${open}${user}>` : user;
        expect(parsePetpetArgs('')).toEqual({});
        expect(parsePetpetArgs(` ${token} `)).toEqual({ userId: user });
        expect(parsePetpetArgs(`<${link}>`)).toEqual({ url: link });
        expect(parsePetpetArgs(`${token} ${link}`)).toEqual({ error: 'usage' });
      }),
    );
  });

  it('a pipe inside a spoiler never splits it, so the spoiler stays hidden', () => {
    expect(parseTopBottomArgs('||secret|plan||')).toEqual({ top: '||secret|plan||', bottom: '' });
    expect(parseTopBottomArgs('||a|b|| | c')).toEqual({ top: '||a|b||', bottom: 'c' });
    fc.assert(
      fc.property(
        fc.stringMatching(/^[a-z]{1,5}$/),
        fc.stringMatching(/^[a-z]{1,5}$/),
        side,
        (a, b, bottom) => {
          const top = `||${a}|${b}||`;
          const parsed = parseTopBottomArgs(`${top} | ${bottom}`);
          expect(parsed).toEqual({ top, bottom: bottom.trim() });
        },
      ),
    );
  });

  it('the split index is a lone pipe outside every spoiler, or none', () => {
    fc.assert(
      fc.property(fc.stringMatching(/^[a|| ]{0,20}$/), (text) => {
        const index = topBottomSplitIndex(text);
        if (index === undefined) return;
        expect(text[index]).toBe('|');
        expect(text[index - 1]).not.toBe('|');
        expect(text[index + 1]).not.toBe('|');
      }),
    );
  });

  it('mentionPrefixed is true only for a bare user or role mention', () => {
    expect(mentionPrefixed('<@123456789012345678>')).toBe(true);
    expect(mentionPrefixed('<@!123456789012345678>')).toBe(true);
    expect(mentionPrefixed('<@&123456789012345678>')).toBe(true);
    expect(mentionPrefixed('?')).toBe(false);
    expect(mentionPrefixed(/x/)).toBe(false);
    fc.assert(
      fc.property(fc.string(), (x) => {
        if (mentionPrefixed(x)) expect(x).toMatch(/^<@[!&]?\d+>$/);
      }),
    );
  });
});
