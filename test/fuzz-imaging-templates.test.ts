import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  cleanSubjectName,
  formatBounty,
  frameStyles,
  frameUsage,
  ImagingError,
  noMentionNames,
  parseFrameArgs,
  parseNamedTemplateArgs,
  parseSourceOnlyArgs,
  parseWatermarkArgs,
  rewardText,
  ripUsage,
  sanitizeTemplateText,
  type TemplateField,
  templateText,
  wantedUsage,
  watermarkStyles,
} from '../src/features/imaging/index.js';

const id = '123456789012345678';
const link = 'https://cdn.discordapp.com/attachments/1/2/a.png';
const sourceToken = fc.constantFrom(`<@${id}>`, `<@!${id}>`, id, link, `<${link}>`);
const word = fc.stringMatching(/^[a-z]{1,8}$/);

describe('template prefix arguments', () => {
  it('reads a leading source and splits name | text', () => {
    expect(parseNamedTemplateArgs(`<@${id}> 5 cookies`)).toEqual({
      userId: id,
      name: '',
      text: '5 cookies',
    });
    expect(parseNamedTemplateArgs('my cat | $1m')).toEqual({ name: 'my cat', text: '$1m' });
    expect(parseNamedTemplateArgs(`${link} boss |`)).toEqual({ url: link, name: 'boss', text: '' });
    expect(parseNamedTemplateArgs('')).toEqual({ name: '', text: '' });
    // a mention after the text is text, not a source
    expect(parseNamedTemplateArgs(`hi <@${id}>`)).toEqual({ name: '', text: `hi <@${id}>` });
    expect(parseNamedTemplateArgs(`<@${id}> ${link}`)).toEqual({ error: 'usage' });
  });

  it('source-only commands take nothing or one source', () => {
    expect(parseSourceOnlyArgs('')).toEqual({});
    expect(parseSourceOnlyArgs(id)).toEqual({ userId: id });
    expect(parseSourceOnlyArgs(link)).toEqual({ url: link });
    expect(parseSourceOnlyArgs('please')).toEqual({ error: 'usage' });
    expect(parseSourceOnlyArgs(`${id} ${id}`)).toEqual({ error: 'usage' });
  });

  it('watermark takes a style or its alias, and a source in any order', () => {
    expect(parseWatermarkArgs('IFUNNY')).toEqual({ style: 'ifunny' });
    expect(parseWatermarkArgs(`${id} hypercam`)).toEqual({ userId: id, style: 'hypercam' });
    expect(parseWatermarkArgs('', 'bandicam')).toEqual({ style: 'bandicam' });
    expect(parseWatermarkArgs('imgflip', 'bandicam')).toEqual({ error: 'usage' });
    expect(parseWatermarkArgs('')).toEqual({ error: 'usage' });
    expect(parseWatermarkArgs('ifunny hypercam')).toEqual({ error: 'usage' });
    expect(parseWatermarkArgs('sparkle')).toEqual({ error: 'usage' });
  });

  it('frame needs a style; the rest is the caption, even a style word', () => {
    expect(parseFrameArgs('polaroid best day ever')).toEqual({
      style: 'polaroid',
      caption: 'best day ever',
    });
    expect(parseFrameArgs(`${link} tv`)).toEqual({ url: link, style: 'tv', caption: '' });
    expect(parseFrameArgs('painting tv dinner')).toEqual({
      style: 'painting',
      caption: 'tv dinner',
    });
    expect(parseFrameArgs('best day')).toEqual({ error: 'usage' });
  });

  it('never throws on any input', async () => {
    await fc.assert(
      fc.property(fc.string({ maxLength: 200 }), (rest) => {
        parseNamedTemplateArgs(rest);
        parseSourceOnlyArgs(rest);
        parseWatermarkArgs(rest);
        parseWatermarkArgs(rest, 'ifunny');
        parseFrameArgs(rest);
      }),
    );
  });

  it('finds the source and style among the leading words, in any order', async () => {
    await fc.assert(
      fc.property(
        sourceToken,
        fc.constantFrom(...frameStyles),
        fc.boolean(),
        fc.array(word, { maxLength: 4 }),
        (source, style, sourceFirst, caption) => {
          const head = sourceFirst ? `${source} ${style}` : `${style} ${source}`;
          const parsed = parseFrameArgs(`${head} ${caption.join(' ')}`);
          if ('error' in parsed) throw new Error('usage');
          expect(parsed.style).toBe(style);
          expect(parsed.url !== undefined || parsed.userId !== undefined).toBe(true);
          expect(parsed.caption).toBe(caption.join(' '));
        },
      ),
    );
    await fc.assert(
      fc.property(fc.constantFrom(...watermarkStyles), sourceToken, (style, source) => {
        const parsed = parseWatermarkArgs(`${source} ${style}`);
        expect('error' in parsed ? null : parsed.style).toBe(style);
      }),
    );
  });

  it('keeps the name and text apart around the first pipe', async () => {
    await fc.assert(
      fc.property(
        fc.stringMatching(/^[a-z ]{0,20}$/),
        fc.stringMatching(/^[a-z0-9 ]{0,20}$/),
        (name, text) => {
          const parsed = parseNamedTemplateArgs(`${name} | ${text}`);
          if ('error' in parsed) throw new Error('usage');
          expect(parsed.name).toBe(name.trim());
          expect(parsed.text).toBe(text.trim());
        },
      ),
    );
  });
});

describe('template text', () => {
  const fields = Object.keys(templateText) as TemplateField[];

  it('is empty when nothing is typed, and refuses text over the limit', () => {
    expect(sanitizeTemplateText('   ', 'name', noMentionNames)).toBe('');
    expect(sanitizeTemplateText('​', 'name', noMentionNames)).toBe('');
    expect(sanitizeTemplateText('a\nb', 'name', noMentionNames)).toBe('a b');
    expect(sanitizeTemplateText('a\nb\nc\nd', 'epitaph', noMentionNames)).toBe('a\nb\nc');
    expect(() =>
      sanitizeTemplateText('x'.repeat(templateText.name.chars + 1), 'name', noMentionNames),
    ).toThrow(`Keep the name under ${templateText.name.chars} characters.`);
  });

  it('stays within each field limit or throws a user-safe error', async () => {
    await fc.assert(
      fc.property(fc.string({ maxLength: 300 }), fc.constantFrom(...fields), (raw, field) => {
        try {
          const text = sanitizeTemplateText(raw, field, noMentionNames);
          const limit = templateText[field];
          expect([...text].length).toBeLessThanOrEqual(limit.chars);
          expect(text.split('\n').length).toBeLessThanOrEqual(limit.lines);
        } catch (error) {
          expect(error).toBeInstanceOf(ImagingError);
        }
      }),
    );
  });

  it('leaves spoilers out, so text that is all spoiler is empty', async () => {
    expect(sanitizeTemplateText('my ||secret|| cat', 'name', noMentionNames)).toBe('my cat');
    expect(sanitizeTemplateText('||secret||', 'name', noMentionNames)).toBe('');
    expect(sanitizeTemplateText('||a\nb||', 'epitaph', noMentionNames)).toBe('');
    // a spoiler ends at the first closing pair, like Discord's
    expect(sanitizeTemplateText('a ||b||c|| d', 'name', noMentionNames)).toBe('a c|| d');
    await fc.assert(
      fc.property(
        fc.string({ maxLength: 60 }).filter((inner) => !inner.includes('|')),
        (inner) => {
          const text = sanitizeTemplateText(`a ||${inner}x|| b`, 'caption', noMentionNames);
          expect(text).toBe('a b');
        },
      ),
    );
  });

  it('says mentions count as their names when they push text over the limit', () => {
    const names = { ...noMentionNames, users: new Map([[id, 'n'.repeat(40)]]) };
    expect(() => sanitizeTemplateText(`<@${id}>`, 'name', names)).toThrow(
      `Keep the name under ${templateText.name.chars} characters (mentions count as the names they show).`,
    );
    expect(() => sanitizeTemplateText('x'.repeat(40), 'name', names)).toThrow(
      `Keep the name under ${templateText.name.chars} characters.`,
    );
  });

  it('usage of text templates says a leading long number is a user ID', () => {
    for (const usage of [wantedUsage, ripUsage, frameUsage]) {
      expect(usage('?')).toContain('17-20 digit number is a user ID');
    }
  });

  it('display names become one short line', async () => {
    await fc.assert(
      fc.property(fc.string({ maxLength: 100 }), (name) => {
        const clean = cleanSubjectName(name);
        expect(clean).not.toMatch(/\n/);
        expect([...clean].length).toBeLessThanOrEqual(templateText.name.chars);
      }),
    );
  });
});

describe('wanted rewards', () => {
  const seed = '123';
  const amount = fc.integer({ min: 0, max: 999_999_999_999 });

  it('reads any typed amount back as the same dollars', async () => {
    await fc.assert(
      fc.property(amount, fc.boolean(), (n, dollar) => {
        const prefix = dollar ? '$' : '';
        expect(rewardText(`${prefix}${n}`, seed)).toBe(formatBounty(n));
        expect(rewardText(`${prefix}${n.toLocaleString('en-US')}`, seed)).toBe(formatBounty(n));
      }),
    );
    await fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 999 }),
        fc.constantFrom(['k', 1e3], ['m', 1e6], ['b', 1e9], ['K', 1e3], ['M', 1e6]),
        (n, [suffix, multiplier]) => {
          expect(rewardText(`${n}${suffix}`, seed)).toBe(formatBounty(n * Number(multiplier)));
        },
      ),
    );
  });

  it('never throws, never returns nothing, and keeps text that is not an amount', async () => {
    await fc.assert(
      fc.property(fc.string({ maxLength: 60 }), fc.string({ maxLength: 20 }), (text, id) => {
        const reward = rewardText(text, id);
        expect(reward.length).toBeGreaterThan(0);
        if (!/\d/.test(text) && text.trim()) expect(reward).toBe(text.trim());
      }),
    );
  });
});
