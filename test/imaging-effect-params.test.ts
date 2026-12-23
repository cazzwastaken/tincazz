import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  acceptedValues,
  applyEffect,
  colourNames,
  defaultEffectValue,
  effectParam,
  effectValueUsage,
  type Frames,
  hexOf,
  type IntegerParam,
  paramSuggestions,
  parseColour,
  parseEffectArgs,
  parseEffectValue,
} from '../src/features/imaging/index.js';
import { tintRamp } from '../src/features/imaging/tint.js';

const count: IntegerParam = { kind: 'integer', name: 'count', min: 2, max: 12, default: 4 };
const angle: IntegerParam = { kind: 'integer', name: 'angle', min: -90, max: 90, default: 0 };
/** Any integer parameter between -500 and 500, negative ranges included. */
const range = fc
  .tuple(fc.integer({ min: -500, max: 500 }), fc.integer({ min: -500, max: 500 }), fc.nat(1000))
  .map(([a, b, pick]): IntegerParam => {
    const [min, max] = a <= b ? [a, b] : [b, a];
    return { kind: 'integer', name: 'amount', min, max, default: min + (pick % (max - min + 1)) };
  });
const luma = (r: number, g: number, b: number) => 0.299 * r + 0.587 * g + 0.114 * b;

describe('colour values', () => {
  it('reads names, #rgb and #rrggbb in any case', () => {
    expect(parseColour('red')).toEqual({ r: 0xe5, g: 0x39, b: 0x35 });
    expect(parseColour('  BLUE ')).toEqual(parseColour('blue'));
    expect(parseColour('#F80')).toEqual({ r: 255, g: 136, b: 0 });
    expect(parseColour('#ff8800')).toEqual({ r: 255, g: 136, b: 0 });
    expect(parseColour('ff8800')).toEqual({ r: 255, g: 136, b: 0 });
    expect(parseColour('c0ffee')).toEqual({ r: 0xc0, g: 0xff, b: 0xee });
    expect(parseColour('#decade')).toEqual({ r: 0xde, g: 0xca, b: 0xde });
    for (const bad of [
      '',
      'f80',
      'bad',
      'decade',
      'FACADE',
      '#ff880',
      '#ff88000',
      '#gg0000',
      'reddish',
      'constructor',
    ]) {
      expect(parseColour(bad), bad).toBeUndefined();
    }
  });

  it('reads a bare code only with a digit in it, so a word is never a colour', async () => {
    await fc.assert(
      fc.property(fc.stringMatching(/^[0-9a-fA-F]{6}$/), (code) => {
        expect(parseColour(code) !== undefined).toBe(/\d/.test(code));
        expect(parseColour(`#${code}`)).toBeDefined();
      }),
    );
  });

  it('every named colour parses, and the list fits one autocomplete page', () => {
    expect(colourNames.length).toBeLessThanOrEqual(25);
    for (const name of colourNames) expect(parseColour(name), name).toBeDefined();
  });

  it('a hex code round trips, and nothing throws', async () => {
    await fc.assert(
      fc.property(fc.nat(255), fc.nat(255), fc.nat(255), (r, g, b) => {
        expect(parseColour(hexOf({ r, g, b }))).toEqual({ r, g, b });
        expect(parseColour(hexOf({ r, g, b }).toUpperCase())).toEqual({ r, g, b });
      }),
    );
    await fc.assert(
      fc.property(fc.string({ unit: 'binary' }), (text) => {
        parseColour(text);
        const parsed = parseEffectValue({ kind: 'colour', default: 'red' }, text);
        if ('error' in parsed) expect(parsed.error).toContain('#ff8800');
      }),
    );
  });

  it('a bad colour names what was given and every accepted value', () => {
    const parsed = parseEffectValue({ kind: 'colour', default: 'red' }, 'pur`ple`ish');
    expect(parsed).toEqual({
      error: `\`pur'ple'ish\` is not a colour. Use ${acceptedValues({ kind: 'colour', default: 'red' })}.`,
    });
    for (const name of colourNames) expect('error' in parsed && parsed.error).toContain(name);
    const long = parseEffectValue({ kind: 'colour', default: 'red' }, 'x'.repeat(500));
    expect('error' in long && long.error.length).toBeLessThan(400);
  });
});

describe('integer values', () => {
  it('accepts whole numbers in range only', () => {
    expect(parseEffectValue(count, '2')).toEqual({ value: { kind: 'integer', amount: 2 } });
    expect(parseEffectValue(count, '+12')).toEqual({ value: { kind: 'integer', amount: 12 } });
    for (const bad of ['1', '13', '4.5', '-3', 'four', '', '1e1', '0x4']) {
      expect(parseEffectValue(count, bad), bad).toEqual({
        error: expect.stringContaining('a whole number from 2 to 12'),
      });
    }
    expect(defaultEffectValue(count)).toEqual({ kind: 'integer', amount: 4 });
  });

  it('reads a sign, so a range can go below zero', () => {
    expect(parseEffectValue(angle, '-45')).toEqual({ value: { kind: 'integer', amount: -45 } });
    expect(parseEffectValue(angle, ' -90 ')).toEqual({ value: { kind: 'integer', amount: -90 } });
    expect(parseEffectValue(angle, '-0')).toEqual({ value: { kind: 'integer', amount: 0 } });
    expect(parseEffectValue(angle, '+90')).toEqual({ value: { kind: 'integer', amount: 90 } });
    for (const bad of ['-91', '--5', '+-5', '- 5', '-']) {
      expect(parseEffectValue(angle, bad), bad).toEqual({
        error: expect.stringContaining('a whole number from -90 to 90'),
      });
    }
    expect(paramSuggestions(angle, '').map((c) => c.value)).toEqual(['-90', '0', '90']);
    expect(paramSuggestions(angle, '-').map((c) => c.value)).toEqual(['-90']);
    expect(paramSuggestions(angle, '-45').map((c) => c.value)).toEqual(['-45']);
  });

  it('parses exactly the numbers in range, for any range', async () => {
    await fc.assert(
      fc.property(range, fc.integer({ min: -1000, max: 1000 }), fc.boolean(), (param, n, plus) => {
        const text = plus && n >= 0 ? `+${n}` : String(n);
        const parsed = parseEffectValue(param, text);
        expect('value' in parsed).toBe(n >= param.min && n <= param.max);
        if ('value' in parsed) expect(parsed.value).toEqual({ kind: 'integer', amount: n });
      }),
    );
  });
});

describe('value suggestions', () => {
  const colour = { kind: 'colour', default: 'red' } as const;

  it('offers every colour name for nothing typed, the default marked', () => {
    const all = paramSuggestions(colour, '');
    expect(all.map((c) => c.value)).toEqual(colourNames);
    expect(all[0]?.name).toBe('red · #e53935 (default)');
  });

  it('ranks names starting with the text before names containing it', () => {
    expect(paramSuggestions(colour, 'p').map((c) => c.value)).toEqual([
      'purple',
      'pink',
      'blurple',
      'sepia',
    ]);
    expect(paramSuggestions(colour, 'zzz')).toEqual([]);
  });

  it('puts a typed hex code first, written in full', () => {
    expect(paramSuggestions(colour, '#F80')[0]).toEqual({ name: '#ff8800', value: '#ff8800' });
    // The start of a code offers the named colours' codes that begin with it.
    expect(paramSuggestions(colour, '#').map((c) => c.value)).toHaveLength(colourNames.length);
    expect(paramSuggestions(colour, '#FF')).toEqual([{ name: '#ff6f91 · rose', value: '#ff6f91' }]);
    expect(paramSuggestions(colour, '#ff0')).toEqual([{ name: '#ffff00', value: '#ffff00' }]);
  });

  it('suggests numbers in range, a typed one first', () => {
    expect(paramSuggestions(count, '').map((c) => c.name)).toEqual(['2', '4 (default)', '12']);
    expect(paramSuggestions(count, '1').map((c) => c.value)).toEqual(['12']);
    expect(paramSuggestions(count, '7').map((c) => c.value)).toEqual(['7']);
    expect(paramSuggestions(count, '99')).toEqual([]);
    expect(
      paramSuggestions({ ...count, suggestions: [3, 6, 9, 99] }, '').map((c) => c.value),
    ).toEqual(['3', '6', '9']);
  });

  it('never offers more than 25 or an invalid value', async () => {
    await fc.assert(
      fc.property(fc.string(), fc.boolean(), range, (text, useColour, numbers) => {
        const param = useColour ? colour : numbers;
        const choices = paramSuggestions(param, text);
        expect(choices.length).toBeLessThanOrEqual(25);
        for (const choice of choices) {
          expect('value' in parseEffectValue(param, choice.value)).toBe(true);
          expect(choice.name.length).toBeLessThanOrEqual(100);
        }
      }),
    );
  });
});

describe('tint', () => {
  function still(pixels: [number, number, number, number][]): Frames {
    return {
      data: Buffer.from(pixels.flat()),
      width: pixels.length,
      pageHeight: 1,
      pages: 1,
      delay: [0],
      loop: 0,
    };
  }

  it('is a colour effect with a colour defaulting to red', () => {
    expect(effectParam('tint')).toEqual({ kind: 'colour', default: 'red' });
  });

  it('keeps black, white and alpha, and recolours mid-tones', async () => {
    const src = still([
      [0, 0, 0, 255],
      [255, 255, 255, 128],
      [128, 128, 128, 0],
      [10, 200, 30, 77],
    ]);
    const out = await applyEffect(src, 'tint', {
      value: { kind: 'colour', rgb: { r: 30, g: 136, b: 229 } },
    });
    expect([...out.data.subarray(0, 4)]).toEqual([0, 0, 0, 255]);
    expect([...out.data.subarray(4, 8)]).toEqual([255, 255, 255, 128]);
    expect([out.data[11], out.data[15]]).toEqual([0, 77]);
    // Grey becomes blue-ish: more blue than red.
    expect(out.data[10] ?? 0).toBeGreaterThan(out.data[8] ?? 0);
  });

  it('uses red without a value', async () => {
    const src = still([[128, 128, 128, 255]]);
    const plain = await applyEffect(src, 'tint');
    const red = await applyEffect(src, 'tint', {
      value: { kind: 'colour', rgb: parseColour('red') ?? { r: 0, g: 0, b: 0 } },
    });
    expect(plain.data.equals(red.data)).toBe(true);
    expect((plain.data[0] ?? 0) > (plain.data[2] ?? 0)).toBe(true);
  });

  it('preserves brightness for any colour and level', async () => {
    await fc.assert(
      fc.property(fc.nat(255), fc.nat(255), fc.nat(255), fc.nat(255), (r, g, b, level) => {
        const ramp = tintRamp({ r, g, b });
        const out = luma(ramp[level * 3] ?? 0, ramp[level * 3 + 1] ?? 0, ramp[level * 3 + 2] ?? 0);
        // Rounding each channel moves the luma by at most half a level.
        expect(Math.abs(out - level)).toBeLessThanOrEqual(0.5 + 1e-9);
      }),
    );
  });

  it('prefix: a bad colour explains the accepted values with an example', () => {
    const parsed = parseEffectArgs('purpleish', 'tint');
    if (!('error' in parsed) || parsed.error !== 'value') throw new Error('expected a value error');
    expect(effectValueUsage('?', parsed.effect, parsed.message)).toBe(
      `\`purpleish\` is not a colour. Use ${acceptedValues({ kind: 'colour', default: 'red' })}. Like \`?tint blue\`, or leave it out for the default.`,
    );
  });
});
