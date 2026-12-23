import { escapeMarkdown } from 'discord.js';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { giveaway } from '../src/features/giveaways/config.js';
import {
  parseBonusList,
  parseClaimWithin,
  parseCoinPrize,
  parseGiveawayDescription,
  parseGiveawayDuration,
  parseGiveawayPrize,
  parseGiveawayWinners,
  parseMinAge,
  parseRepeat,
  parseRoleList,
  parseStartIn,
  repeatText,
} from '../src/features/giveaways/inputs.js';

describe('giveaway inputs', () => {
  it.each([
    ['1 minute', 60_000],
    [' 12 HOURS ', 43_200_000],
    ['1 day', 86_400_000],
    ['30d', 2_592_000_000],
    ['0m', null],
    ['31days', null],
    ['1.5 hours', null],
    ['-2m', null],
    ['2h 30m', null],
    ['9999999999999999999d', null],
  ] as const)('parses %s', (input, expected) => {
    expect(parseGiveawayDuration(input)).toBe(expected);
  });

  it('parses supported units and rejects durations outside the configured interval', async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 50_000 }),
        fc.constantFrom(['m', 1], ['hour', 60], ['days', 1440]),
        fc.constantFrom('', ' ', '\t'),
        (value, [unit, minutes], gap) => {
          const duration = value * minutes * 60_000;
          const valid = duration >= giveaway.minDurationMs && duration <= giveaway.maxDurationMs;
          expect(parseGiveawayDuration(`${value}${gap}${unit}`)).toBe(valid ? duration : null);
        },
      ),
    );
  });

  it('keeps accepted prize names safe for embed titles and list fields', async () => {
    expect(parseGiveawayPrize(' \n One   month \t of Nitro ')).toBe('One month of Nitro');
    expect(parseGiveawayPrize(' \t\n ')).toBeNull();
    expect(parseGiveawayPrize('x'.repeat(101))).toBeNull();
    await fc.assert(
      fc.property(fc.string({ maxLength: 150 }), (input) => {
        const parsed = parseGiveawayPrize(input);
        if (parsed !== null) {
          expect(parsed.length).toBeLessThanOrEqual(giveaway.maxPrizeLength);
          expect(parsed).toBe(parsed.trim());
          expect(`#9007199254740991 · ${escapeMarkdown(parsed)}`.length).toBeLessThanOrEqual(256);
        }
      }),
    );
  });
});

const roleId = fc.bigInt({ min: 10n ** 16n, max: 10n ** 19n - 1n }).map(String);
const day = 86_400_000;

describe('giveaway option parsers', () => {
  it('accepts a winner count within the limits only', async () => {
    expect(parseGiveawayWinners(1)).toBe(1);
    expect(parseGiveawayWinners(' 25 ')).toBe(25);
    expect(parseGiveawayWinners(0)).toBeNull();
    expect(parseGiveawayWinners(26)).toBeNull();
    expect(parseGiveawayWinners(2.5)).toBeNull();
    expect(parseGiveawayWinners('3 winners')).toBeNull();
    await fc.assert(
      fc.property(fc.integer({ min: -100, max: 100 }), (value) => {
        const valid = value >= giveaway.minWinners && value <= giveaway.maxWinners;
        expect(parseGiveawayWinners(value)).toBe(valid ? value : null);
        expect(parseGiveawayWinners(String(value))).toBe(valid ? value : null);
      }),
    );
  });

  it('tidies a description and refuses an empty or long one', () => {
    expect(parseGiveawayDescription('  Two   words \n\n\n\n Next\tline  ')).toBe(
      'Two words\n\nNext line',
    );
    expect(parseGiveawayDescription(' \n\t ')).toBeNull();
    expect(parseGiveawayDescription('x'.repeat(giveaway.maxDescriptionLength))).not.toBeNull();
    expect(parseGiveawayDescription('x'.repeat(giveaway.maxDescriptionLength + 1))).toBeNull();
  });

  it.each([
    [parseStartIn, '1m', 60_000],
    [parseStartIn, '1d 12h', 1.5 * day],
    [parseStartIn, '30 days', 30 * day],
    [parseStartIn, '31d', null],
    [parseStartIn, '30s', null],
    [parseClaimWithin, '10m', 600_000],
    [parseClaimWithin, '9m', null],
    [parseClaimWithin, '1w', 7 * day],
    [parseClaimWithin, '1w 1m', null],
    [parseMinAge, '1h', 3_600_000],
    [parseMinAge, '59m', null],
    [parseMinAge, '52w 1d', 365 * day],
    [parseMinAge, '366d', null],
    [parseMinAge, '2w', 14 * day],
  ] as const)('%o reads %s', (parse, input, expected) => {
    expect(parse(input)).toBe(expected);
  });

  it('reads each repeat choice', () => {
    expect(parseRepeat('daily')).toBe(day);
    expect(parseRepeat(' Weekly ')).toBe(7 * day);
    expect(parseRepeat('monthly')).toBe(30 * day);
    expect(parseRepeat('off')).toBe(0);
    expect(parseRepeat('hourly')).toBeNull();
    expect(parseRepeat('constructor')).toBeNull();
    expect(repeatText(7 * day)).toBe('weekly');
    expect(repeatText(2 * day)).toBe('every 2 days');
  });

  it('caps the coins per winner and over every winner', () => {
    expect(parseCoinPrize(1_000_000, 5)).toBe(1_000_000);
    expect(parseCoinPrize(1_000_000, 6)).toBeNull();
    expect(parseCoinPrize(0, 1)).toBeNull();
    expect(parseCoinPrize(1_000_001, 1)).toBeNull();
    expect(parseCoinPrize(1.5, 1)).toBeNull();
  });

  it('reads role lists of mentions only', () => {
    const a = '123456789012345678';
    const b = '223456789012345678';
    expect(parseRoleList(`<@&${a}> <@&${b}>, <@&${a}>`)).toEqual([a, b]);
    expect(parseRoleList(`<@&${a}>,<@&${b}>`)).toEqual([a, b]);
    expect(parseRoleList(`<@&${a}> and <@&${b}>`)).toBeNull();
    expect(parseRoleList(`<@${a}>`)).toBeNull();
    expect(parseRoleList('  ')).toBeNull();
    expect(parseRoleList(`<@&${a}> <@&${b}>`, 1)).toBeNull();
  });

  it('round-trips generated role mentions', async () => {
    await fc.assert(
      fc.property(
        fc.array(roleId, { minLength: 1, maxLength: 8 }),
        fc.array(fc.constantFrom(' ', ',', ', ', '\n', '  '), { minLength: 9, maxLength: 9 }),
        (ids, gaps) => {
          const input = ids.map((id, i) => `${gaps[i]}<@&${id}>`).join('') + gaps[8];
          const unique = [...new Set(ids)];
          const parsed = parseRoleList(input, 5);
          expect(parsed).toEqual(unique.length <= 5 ? unique : null);
        },
      ),
    );
  });

  it('reads bonus rules', () => {
    const a = '123456789012345678';
    const b = '223456789012345678';
    expect(parseBonusList(`<@&${a}>=2 <@&${b}> = +10`)).toEqual([
      { roleId: a, bonus: 2 },
      { roleId: b, bonus: 10 },
    ]);
    expect(parseBonusList(`<@&${a}>=2, <@&${a}>=3`)).toBeNull();
    expect(parseBonusList(`<@&${a}>=0`)).toBeNull();
    expect(parseBonusList(`<@&${a}>=11`)).toBeNull();
    expect(parseBonusList(`<@&${a}>=1000`)).toBeNull();
    expect(parseBonusList(`<@&${a}>`)).toBeNull();
    expect(parseBonusList(`<@&${a}>=2 extra`)).toBeNull();
    expect(parseBonusList('')).toBeNull();
  });

  it('round-trips generated bonus rules and enforces the limits', async () => {
    await fc.assert(
      fc.property(
        fc.array(fc.tuple(roleId, fc.integer({ min: 0, max: 12 })), { minLength: 1, maxLength: 7 }),
        fc.constantFrom(' ', ', ', ','),
        (pairs, gap) => {
          const input = pairs.map(([id, bonus]) => `<@&${id}>=${bonus}`).join(gap);
          const valid =
            pairs.length <= giveaway.maxBonusRules &&
            new Set(pairs.map(([id]) => id)).size === pairs.length &&
            pairs.every(
              ([, bonus]) => bonus >= giveaway.minBonus && bonus <= giveaway.maxBonusPerRole,
            );
          expect(parseBonusList(input)).toEqual(
            valid ? pairs.map(([id, bonus]) => ({ roleId: id, bonus })) : null,
          );
        },
      ),
    );
  });

  it('never throws on arbitrary text', async () => {
    await fc.assert(
      fc.property(fc.string({ maxLength: 200 }), (input) => {
        parseGiveawayWinners(input);
        parseStartIn(input);
        parseClaimWithin(input);
        parseMinAge(input);
        parseRepeat(input);
        const description = parseGiveawayDescription(input);
        if (description !== null) expect(description).toBe(description.trim());
        const roles = parseRoleList(input);
        if (roles !== null) expect(roles.length).toBeLessThanOrEqual(giveaway.maxRolesPerList);
        const bonus = parseBonusList(input);
        if (bonus !== null) expect(bonus.length).toBeLessThanOrEqual(giveaway.maxBonusRules);
      }),
    );
  });
});
