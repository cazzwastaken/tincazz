import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  colourNames,
  type EffectName,
  effectNames,
  effectParam,
  hexOf,
  isEffectName,
  mentionPrefixed,
  parseColour,
  parseEffectArgs,
  parseEffectOptions,
  parseEffectValue,
  parsePetpetArgs,
  parseTopBottomArgs,
  resolveEffectName,
  topBottomSplitIndex,
  valueTextOf,
} from '../src/features/imaging/index.js';

const effect = fc.constantFrom(...effectNames);
const valueEffects = effectNames.filter((name) => effectParam(name));
/** An effect with a parameter, a valid way to write a value and the value it parses to. */
const valued = fc.constantFrom(...valueEffects).chain((e) => {
  const param = effectParam(e);
  if (!param) throw new Error('unreachable');
  const text =
    param.kind === 'colour'
      ? fc.oneof(
          fc.constantFrom(...colourNames).chain((n) => fc.constantFrom(n, n.toUpperCase())),
          fc.tuple(fc.nat(255), fc.nat(255), fc.nat(255), fc.boolean()).map(([r, g, b, upper]) => {
            const code = hexOf({ r, g, b });
            return upper ? code.toUpperCase() : code;
          }),
        )
      : fc.integer({ min: param.min, max: param.max }).map(String);
  return text.map((t) => {
    const parsed = parseEffectValue(param, t);
    if ('error' in parsed) throw new Error(`invalid ${t}`);
    return { effect: e, text: t, value: parsed.value };
  });
});
const valueError = (e: EffectName) => ({
  error: 'value',
  effect: e,
  message: expect.stringContaining('Use '),
});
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
  it('never throws on any string', async () => {
    await fc.assert(
      fc.property(fc.string({ unit: 'binary' }), effect, fc.boolean(), (x, e, alias) => {
        parseEffectArgs(x, alias ? e : undefined);
        parseTopBottomArgs(x);
        parseTopBottomArgs(x, { requireTop: true });
        parsePetpetArgs(x);
      }),
    );
  });

  it('parses an effect with an optional source in any order and case', async () => {
    await fc.assert(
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

  it('an alias takes no effect name, and a missing or repeated one is a usage error', async () => {
    await fc.assert(
      fc.property(effect, effect, (alias, other) => {
        expect(parseEffectArgs('', alias)).toEqual({ effect: alias });
        // Right after an effect that takes a value, another effect name is a bad value instead.
        expect(parseEffectArgs(other, alias)).toEqual(
          effectParam(alias) ? valueError(alias) : { error: 'usage' },
        );
        expect(parseEffectArgs(`${alias} ${other}`)).toEqual(
          effectParam(alias) ? valueError(alias) : { error: 'usage' },
        );
        // After a source too, the first other word is the value of an effect that takes one.
        expect(parseEffectArgs(`${alias} <https://media.tenor.com/a.gif> ${other}`)).toEqual(
          effectParam(alias) ? valueError(alias) : { error: 'usage' },
        );
        expect(parseEffectArgs('')).toEqual({ error: 'usage' });
      }),
    );
  });

  it('unknown words are a usage error, or a value error after an effect with a value', async () => {
    await fc.assert(
      fc.property(
        effect,
        fc.stringMatching(/^[a-z]{1,12}$/).filter((w) => !isEffectName(w) && !parseColour(w)),
        fc.constantFrom('', '<@123456789012345678> ', '<https://media.tenor.com/a.gif> '),
        (e, word, source) => {
          const expected = effectParam(e) ? valueError(e) : { error: 'usage' };
          expect(parseEffectArgs(`${e} ${source}${word}`)).toEqual(expected);
          expect(parseEffectArgs(`${source}${word}`, e)).toEqual(expected);
          // Before the effect is named, no word is a value.
          expect(parseEffectArgs(`${word} ${e}`)).toEqual({ error: 'usage' });
        },
      ),
    );
  });

  it('the first word after the effect name that is not a source is its value', async () => {
    await fc.assert(
      fc.property(
        valued,
        fc.option(url, { nil: undefined }),
        fc.option(userId, { nil: undefined }),
        fc.boolean(),
        fc.boolean(),
        ({ effect: e, text, value }, link, user, alias, sourceFirst) => {
          const sources: string[] = [];
          if (link) sources.push(link);
          if (user) sources.push(`<@!${user}>`);
          const expected: Record<string, unknown> = { effect: e, value };
          if (link) expected.url = link;
          if (user) expected.userId = user;
          if (alias) {
            expect(parseEffectArgs([text, ...sources].join(' '), e)).toEqual(expected);
            // The value may also follow the sources.
            expect(parseEffectArgs([...sources, text].join(' '), e)).toEqual(expected);
          } else {
            const words = sourceFirst ? [...sources, e, text] : [e, text, ...sources];
            expect(parseEffectArgs(words.join(' '))).toEqual(expected);
            expect(parseEffectArgs([e, ...sources, text].join(' '))).toEqual(expected);
          }
          // Given twice, the second is an unknown word.
          expect(parseEffectArgs(`${text} ${text}`, e)).toEqual({ error: 'usage' });
        },
      ),
    );
  });

  it('a link or user where the value would be is a source, and the default is used', async () => {
    await fc.assert(
      fc.property(valued, url, userId, ({ effect: e }, link, user) => {
        expect(parseEffectArgs(`${e} ${user}`)).toEqual({ effect: e, userId: user });
        expect(parseEffectArgs(`<${link}> ${user}`, e)).toEqual({
          effect: e,
          url: link,
          userId: user,
        });
      }),
    );
  });

  it('/effect options: any case, the value checked against the parameter', async () => {
    await fc.assert(
      fc.property(effect, fc.string(), fc.boolean(), (e, text, upper) => {
        const name = upper ? ` ${e.toUpperCase()} ` : e;
        const param = effectParam(e);
        const result = parseEffectOptions(name, text);
        if (!text.trim()) {
          expect(result).toEqual({ effect: e });
        } else if (!param) {
          expect(result).toEqual({ error: expect.stringContaining('takes no value') });
        } else {
          const parsed = parseEffectValue(param, valueTextOf(text));
          expect(result).toEqual('error' in parsed ? parsed : { effect: e, value: parsed.value });
        }
      }),
    );
    await fc.assert(
      fc.property(fc.string({ unit: 'binary' }), fc.string(), (name, text) => {
        const result = parseEffectOptions(name, text);
        if (!resolveEffectName(name)) {
          expect(result).toEqual({ error: expect.stringContaining('There is no effect called') });
          expect('error' in result && result.error.length).toBeLessThan(120);
        }
      }),
    );
  });

  it('top and bottom split on the first lone pipe, never inside a spoiler', async () => {
    await fc.assert(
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

  it('petpet takes nothing, one link or one user', async () => {
    await fc.assert(
      fc.property(url, userId, fc.constantFrom('', '<@', '<@!'), (link, user, open) => {
        const token = open ? `${open}${user}>` : user;
        expect(parsePetpetArgs('')).toEqual({});
        expect(parsePetpetArgs(` ${token} `)).toEqual({ userId: user });
        expect(parsePetpetArgs(`<${link}>`)).toEqual({ url: link });
        expect(parsePetpetArgs(`${token} ${link}`)).toEqual({ error: 'usage' });
      }),
    );
  });

  it('a pipe inside a spoiler never splits it, so the spoiler stays hidden', async () => {
    expect(parseTopBottomArgs('||secret|plan||')).toEqual({ top: '||secret|plan||', bottom: '' });
    expect(parseTopBottomArgs('||a|b|| | c')).toEqual({ top: '||a|b||', bottom: 'c' });
    await fc.assert(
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

  it('the split index is a lone pipe outside every spoiler, or none', async () => {
    await fc.assert(
      fc.property(fc.stringMatching(/^[a|| ]{0,20}$/), (text) => {
        const index = topBottomSplitIndex(text);
        if (index === undefined) return;
        expect(text[index]).toBe('|');
        expect(text[index - 1]).not.toBe('|');
        expect(text[index + 1]).not.toBe('|');
      }),
    );
  });

  it('mentionPrefixed is true only for a bare user or role mention', async () => {
    expect(mentionPrefixed('<@123456789012345678>')).toBe(true);
    expect(mentionPrefixed('<@!123456789012345678>')).toBe(true);
    expect(mentionPrefixed('<@&123456789012345678>')).toBe(true);
    expect(mentionPrefixed('?')).toBe(false);
    expect(mentionPrefixed(/x/)).toBe(false);
    await fc.assert(
      fc.property(fc.string(), (x) => {
        if (mentionPrefixed(x)) expect(x).toMatch(/^<@[!&]?\d+>$/);
      }),
    );
  });
});
