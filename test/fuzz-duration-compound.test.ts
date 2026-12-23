import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  type DurationRules,
  durationUnits,
  parseCompoundDuration,
  splitDurationPrefix,
} from '../src/features/duration/index.js';

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;

const rules: DurationRules = {
  units: Object.assign({}, ...Object.values(durationUnits)),
  minMs: minute,
  maxMs: 365 * day,
  maxDigits: 6,
  maxLength: 40,
};

const families = [
  { name: 'second', ms: 1000, units: Object.keys(durationUnits.second) },
  { name: 'minute', ms: minute, units: Object.keys(durationUnits.minute) },
  { name: 'hour', ms: hour, units: Object.keys(durationUnits.hour) },
  { name: 'day', ms: day, units: Object.keys(durationUnits.day) },
  { name: 'week', ms: 7 * day, units: Object.keys(durationUnits.week) },
];

describe('parseCompoundDuration', () => {
  it('adds the parts of a compound duration', () => {
    expect(parseCompoundDuration('1h30m', rules)).toBe(5_400_000);
    expect(parseCompoundDuration('1h 30m', rules)).toBe(5_400_000);
    expect(parseCompoundDuration('1 h 30 m', rules)).toBe(5_400_000);
    expect(parseCompoundDuration('2d4h', rules)).toBe(187_200_000);
    expect(parseCompoundDuration(' 2D4H ', rules)).toBe(187_200_000);
    expect(parseCompoundDuration('1h 60min', rules)).toBe(2 * hour);
  });

  it('rejects repeated families, junk and out-of-bounds sums', () => {
    for (const text of [
      '1h1h',
      '1h 2hrs',
      '30m 5 mins',
      '',
      'h',
      '1h x',
      '-1h',
      '0m',
      '30s',
      '366d',
      '1234567m',
      '1'.repeat(41),
      `${'1m '.repeat(20)}`,
    ]) {
      expect(parseCompoundDuration(text, rules), text).toBeNull();
    }
  });

  it('parses any set of distinct families to the sum', async () => {
    const part = fc.record({
      family: fc.constantFrom(...families),
      count: fc.integer({ min: 0, max: 99 }),
      pick: fc.nat(),
    });
    await fc.assert(
      fc.property(
        fc.uniqueArray(part, { selector: (p) => p.family.name, minLength: 1 }),
        fc.constantFrom('', ' '),
        (parts, separator) => {
          const total = parts.reduce((sum, p) => sum + p.count * p.family.ms, 0);
          fc.pre(total >= rules.minMs && total <= rules.maxMs);
          const text = parts
            .map((p) => `${p.count}${p.family.units[p.pick % p.family.units.length]}`)
            .join(separator);
          if (text.length > (rules.maxLength ?? Infinity)) return;
          expect(parseCompoundDuration(text, rules)).toBe(total);
        },
      ),
    );
  });

  it('never throws', async () => {
    await fc.assert(
      fc.property(fc.string({ maxLength: 60 }), (text) => {
        const ms = parseCompoundDuration(text, rules);
        expect(ms === null || (ms >= rules.minMs && ms <= rules.maxMs)).toBe(true);
      }),
    );
    await fc.assert(
      fc.property(fc.stringMatching(/^[0-9a-z \t]{0,60}$/), (text) => {
        parseCompoundDuration(text, rules);
      }),
    );
  });
});

describe('splitDurationPrefix', () => {
  it('splits a leading glued duration from the text', () => {
    expect(splitDurationPrefix('2d 4h stretch', rules)).toEqual({
      ms: 187_200_000,
      rest: 'stretch',
    });
    expect(splitDurationPrefix('1h', rules)).toEqual({ ms: hour, rest: '' });
  });

  it('never takes an unglued word', () => {
    expect(splitDurationPrefix('1h 30 min walk', rules)).toEqual({
      ms: hour,
      rest: '30 min walk',
    });
  });

  it('stops before a repeated family', () => {
    expect(splitDurationPrefix('1h 1h x', rules)).toEqual({ ms: hour, rest: '1h x' });
  });

  it('keeps the internal spacing of the rest', () => {
    expect(splitDurationPrefix('1h   a  b', rules)).toEqual({ ms: hour, rest: 'a  b' });
  });

  it('returns null without a leading duration', () => {
    expect(splitDurationPrefix('stretch 1h', rules)).toBeNull();
    expect(splitDurationPrefix('', rules)).toBeNull();
    expect(splitDurationPrefix('0m x', rules)).toBeNull();
  });

  it('returns the trimmed text after any valid glued duration', async () => {
    const glued = fc
      .uniqueArray(
        fc.record({
          family: fc.constantFrom(...families),
          count: fc.integer({ min: 1, max: 99 }),
        }),
        { selector: (p) => p.family.name, minLength: 1 },
      )
      .map((parts) => parts.map((p) => `${p.count}${p.family.units[0]}`).join(''));
    const tail = fc.string({ maxLength: 20 }).filter((t) => !/^\s*\d+[a-z]/i.test(t));
    await fc.assert(
      fc.property(glued, tail, (duration, text) => {
        const total = parseCompoundDuration(duration, rules);
        fc.pre(total !== null);
        const result = splitDurationPrefix(`${duration} ${text}`, rules);
        expect(result?.ms).toBe(total);
        expect(result?.rest).toBe(text.trim());
      }),
    );
  });

  it('never throws', async () => {
    await fc.assert(
      fc.property(fc.string({ maxLength: 80 }), (text) => {
        splitDurationPrefix(text, rules);
      }),
    );
  });
});
