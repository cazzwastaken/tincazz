import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  durationText,
  type ModerationDurationKind,
  moderationDurationHints,
  moderationDurations,
  parseDuration,
  parseModerationDuration,
} from '../src/features/duration/index.js';
import { giveaway } from '../src/features/giveaways/config.js';
import { parseGiveawayDuration } from '../src/features/giveaways/inputs.js';
import { parsePollDuration } from '../src/features/poll/args.js';
import { poll } from '../src/features/poll/config.js';

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;

// The parsers as they were before they shared one core, kept to prove nothing changed.
const oldPollUnits: Record<string, number> = {
  m: minute,
  min: minute,
  mins: minute,
  minute,
  minutes: minute,
  h: hour,
  hr: hour,
  hrs: hour,
  hour,
  hours: hour,
  d: day,
  day,
  days: day,
};
function oldPoll(text: string | undefined | null): number | null | 'default' {
  const value = (text ?? '').trim().toLowerCase();
  if (value === '') return 'default';
  const match = /^(\d{1,6})\s*([a-z]+)$/.exec(value);
  const unit = match?.[2] === undefined ? undefined : oldPollUnits[match[2]];
  if (!match?.[1] || unit === undefined) return null;
  const ms = Number(match[1]) * unit;
  if (ms < poll.minDurationMs || ms > poll.maxDurationMs) return null;
  return ms;
}
const oldGiveawayMinutes = {
  m: 1,
  minute: 1,
  minutes: 1,
  h: 60,
  hour: 60,
  hours: 60,
  d: 1440,
  day: 1440,
  days: 1440,
} as const;
function oldGiveaway(input: string): number | null {
  if (input.length > giveaway.maxDurationLength) return null;
  const match = /^(\d+)[ \t]*(m|minutes?|h|hours?|d|days?)$/i.exec(input.trim());
  if (!match) return null;
  const unit = match[2]?.toLowerCase() as keyof typeof oldGiveawayMinutes;
  const durationMs = Number(match[1]) * oldGiveawayMinutes[unit] * 60_000;
  return durationMs >= giveaway.minDurationMs && durationMs <= giveaway.maxDurationMs
    ? durationMs
    : null;
}

const unitNames = [
  's',
  'sec',
  'm',
  'min',
  'mins',
  'minute',
  'minutes',
  'h',
  'hr',
  'hrs',
  'hour',
  'hours',
  'd',
  'day',
  'days',
  'w',
  'wk',
  'week',
  'weeks',
  'M',
  'H',
  'D',
  'Days',
  'x',
  '',
];
/** Strings near the grammar, where a difference would show, mixed with arbitrary text. */
const nearDuration = fc.oneof(
  fc
    .tuple(
      fc.constantFrom('', ' ', '\t', '\n', '  '),
      fc.oneof(
        fc.nat({ max: 50_000 }).map(String),
        fc.constantFrom('0', '007', '1234567', '-1', '1.5', ''),
      ),
      fc.constantFrom('', ' ', '\t', '\n', ' \t'),
      fc.constantFrom(...unitNames),
      fc.constantFrom('', ' ', '\n', 'x'),
    )
    .map((parts) => parts.join('')),
  fc.string(),
);

describe('shared duration parser', () => {
  it('parses polls exactly as before', () => {
    fc.assert(
      fc.property(nearDuration, (text) => {
        const before = oldPoll(text);
        const after = parsePollDuration(text);
        if (before === 'default')
          expect(after).toEqual({ ok: true, value: poll.defaultDurationMs });
        else if (before === null) expect(after.ok).toBe(false);
        else expect(after).toEqual({ ok: true, value: before });
      }),
      { numRuns: 3000 },
    );
  });

  it('parses giveaways exactly as before', () => {
    fc.assert(
      fc.property(nearDuration, (text) => {
        expect(parseGiveawayDuration(text)).toBe(oldGiveaway(text));
      }),
      { numRuns: 3000 },
    );
  });

  it('never throws and stays within the bounds it is given', () => {
    fc.assert(
      fc.property(
        nearDuration,
        fc.nat({ max: 10 * day }),
        fc.nat({ max: 400 * day }),
        (text, a, b) => {
          const [minMs, maxMs] = a <= b ? [a, b] : [b, a];
          const ms = parseDuration(text, { units: moderationDurations.units, minMs, maxMs });
          if (ms !== null) {
            expect(ms).toBeGreaterThanOrEqual(minMs);
            expect(ms).toBeLessThanOrEqual(maxMs);
          }
        },
      ),
    );
  });

  it('reads every number and unit it writes back', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 999 }),
        fc.constantFrom(...Object.keys(moderationDurations.units)),
        fc.constantFrom('', ' '),
        (value, unit, gap) => {
          const expected =
            value * ((moderationDurations.units as Record<string, number>)[unit] ?? 0);
          const parsed = parseDuration(`${value}${gap}${unit.toUpperCase()}`, {
            units: moderationDurations.units,
            minMs: 0,
            maxMs: Number.MAX_SAFE_INTEGER,
          });
          expect(parsed).toBe(expected);
        },
      ),
    );
  });

  it('does not accept combinations such as 1h30m', () => {
    const rules = { units: moderationDurations.units, minMs: 0, maxMs: 400 * day };
    expect(parseDuration('1h30m', rules)).toBeNull();
    expect(parseDuration('1h 30m', rules)).toBeNull();
  });
});

describe('moderation durations', () => {
  it('reads the examples from the docs', () => {
    expect(parseModerationDuration('30m', 'timeout')).toBe(30 * minute);
    expect(parseModerationDuration('12h', 'timeout')).toBe(12 * hour);
    expect(parseModerationDuration('7d', 'timeout')).toBe(7 * day);
    expect(parseModerationDuration('2w', 'timeout')).toBe(14 * day);
    expect(parseModerationDuration('28d', 'timeout')).toBe(28 * day);
    expect(parseModerationDuration('4w', 'timeout')).toBe(28 * day);
  });

  it('bounds a timeout to 1 minute through 28 days', () => {
    expect(parseModerationDuration('59s', 'timeout')).toBeNull();
    expect(parseModerationDuration('60s', 'timeout')).toBe(minute);
    expect(parseModerationDuration('28d', 'timeout')).toBe(28 * day);
    expect(parseModerationDuration('29d', 'timeout')).toBeNull();
    expect(parseModerationDuration('0', 'timeout')).toBeNull();
    expect(parseModerationDuration('off', 'timeout')).toBeNull();
  });

  it('bounds a timed ban to 1 minute through 365 days', () => {
    expect(parseModerationDuration('30m', 'ban')).toBe(30 * minute);
    expect(parseModerationDuration('2w', 'ban')).toBe(14 * day);
    expect(parseModerationDuration('59s', 'ban')).toBeNull();
    expect(parseModerationDuration('60s', 'ban')).toBe(minute);
    expect(parseModerationDuration('365d', 'ban')).toBe(365 * day);
    expect(parseModerationDuration('366d', 'ban')).toBeNull();
    expect(parseModerationDuration('53w', 'ban')).toBeNull();
    expect(parseModerationDuration('0', 'ban')).toBeNull();
    expect(parseModerationDuration('off', 'ban')).toBeNull();
    expect(moderationDurationHints.ban).toContain('365 days');
  });

  it('lets slowmode be off and take seconds up to 6 hours', () => {
    expect(parseModerationDuration('0', 'slowmode')).toBe(0);
    expect(parseModerationDuration('off', 'slowmode')).toBe(0);
    expect(parseModerationDuration(' OFF ', 'slowmode')).toBe(0);
    expect(parseModerationDuration('0s', 'slowmode')).toBe(0);
    expect(parseModerationDuration('5s', 'slowmode')).toBe(5_000);
    // The option used to take seconds, so a bare number still means seconds.
    expect(parseModerationDuration('5', 'slowmode')).toBe(5_000);
    expect(parseModerationDuration('5', 'timeout')).toBeNull();
    expect(parseModerationDuration('6h', 'slowmode')).toBe(6 * hour);
    expect(parseModerationDuration('21600', 'slowmode')).toBe(6 * hour);
    expect(parseModerationDuration('1.5s', 'slowmode')).toBeNull();
    expect(parseModerationDuration('361m', 'slowmode')).toBeNull();
    expect(parseModerationDuration('1d', 'slowmode')).toBeNull();
  });

  it('keeps every parsed value inside its bounds', () => {
    fc.assert(
      fc.property(
        nearDuration,
        fc.constantFrom('timeout', 'slowmode', 'ban') as fc.Arbitrary<ModerationDurationKind>,
        (text, kind) => {
          const ms = parseModerationDuration(text, kind);
          if (ms === null) return;
          const { minMs, maxMs } = moderationDurations[kind];
          expect(ms === 0 && kind === 'slowmode' ? true : ms >= minMs).toBe(true);
          expect(ms).toBeLessThanOrEqual(maxMs);
        },
      ),
      { numRuns: 2000 },
    );
  });

  it('describes a length in the largest whole unit', () => {
    expect(durationText(0)).toBe('off');
    expect(durationText(5_000)).toBe('5 seconds');
    expect(durationText(minute)).toBe('1 minute');
    expect(durationText(90 * minute)).toBe('90 minutes');
    expect(durationText(2 * hour)).toBe('2 hours');
    expect(durationText(14 * day)).toBe('2 weeks');
    expect(durationText(10 * day)).toBe('10 days');
  });
});
