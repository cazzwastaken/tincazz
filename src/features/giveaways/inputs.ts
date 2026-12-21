import {
  type DurationRules,
  durationText,
  durationUnits,
  parseCompoundDuration,
  parseDuration,
} from '../duration/index.js';
import { giveaway, type RepeatChoice } from './config.js';

// Only the full names and the single letters, as before the parsers were shared.
const { m, minute, minutes } = durationUnits.minute;
const { h, hour, hours } = durationUnits.hour;
const { d, day, days } = durationUnits.day;
const units = { m, minute, minutes, h, hour, hours, d, day, days };

/** The newer duration options take every minute to week name and combinations such as `1d 12h`. */
const compoundUnits = {
  ...durationUnits.minute,
  ...durationUnits.hour,
  ...durationUnits.day,
  ...durationUnits.week,
};
const compoundLength = 40;

function compound(input: string, minMs: number, maxMs: number): number | null {
  const rules: DurationRules = {
    units: compoundUnits,
    minMs,
    maxMs,
    maxDigits: 6,
    maxLength: compoundLength,
  };
  return parseCompoundDuration(input, rules);
}

export function parseGiveawayDuration(input: string): number | null {
  return parseDuration(input, {
    units,
    minMs: giveaway.minDurationMs,
    maxMs: giveaway.maxDurationMs,
    gap: 'space-or-tab',
    maxLength: giveaway.maxDurationLength,
  });
}

export function parseGiveawayPrize(input: string): string | null {
  if (input.length > giveaway.maxPrizeLength) return null;
  const prize = input.replace(/\s+/gu, ' ').trim();
  return prize || null;
}

/**
 * The description, with each line's spaces collapsed and at most one blank line in a row.
 * Null when it is too long or holds no text.
 */
export function parseGiveawayDescription(input: string): string | null {
  if (input.length > giveaway.maxDescriptionLength) return null;
  const description = input
    .replace(/\r\n?/gu, '\n')
    .split('\n')
    .map((line) => line.replace(/[^\S\n]+/gu, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/gu, '\n\n')
    .trim();
  return description || null;
}

/** A whole number of winners within the limits, from an integer option or typed digits. */
export function parseGiveawayWinners(input: number | string): number | null {
  const value =
    typeof input === 'number' ? input : /^\s*\d{1,3}\s*$/u.test(input) ? Number(input) : Number.NaN;
  return Number.isInteger(value) && value >= giveaway.minWinners && value <= giveaway.maxWinners
    ? value
    : null;
}

/** How long from now a scheduled giveaway starts. */
export function parseStartIn(input: string): number | null {
  return compound(input, giveaway.minStartInMs, giveaway.maxStartInMs);
}

/** How long a winner has to press Claim. */
export function parseClaimWithin(input: string): number | null {
  return compound(input, giveaway.minClaimWithinMs, giveaway.maxClaimWithinMs);
}

/** A minimum account age or time in the server. */
export function parseMinAge(input: string): number | null {
  return compound(input, giveaway.minAgeMs, giveaway.maxAgeMs);
}

const roleMention = /<@&(\d{17,20})>/gu;
const separators = /^[\s,]*$/u;

/**
 * The role IDs mentioned in a role list option (`@Booster @Patron`), in order and without
 * repeats. Null when it mentions no role, more than `max` roles, or holds anything else.
 */
export function parseRoleList(
  input: string,
  max: number = giveaway.maxRolesPerList,
): string[] | null {
  const ids = new Set<string>();
  let last = 0;
  for (const match of input.matchAll(roleMention)) {
    if (!separators.test(input.slice(last, match.index))) return null;
    ids.add(match[1] as string);
    if (ids.size > max) return null;
    last = match.index + match[0].length;
  }
  if (ids.size === 0 || !separators.test(input.slice(last))) return null;
  return [...ids];
}

const bonusRule = /<@&(\d{17,20})>\s*=\s*\+?(\d{1,3})(?!\d)/gu;

/**
 * Bonus entry rules (`@Booster=2 @Patron=5`), separated by spaces or commas. Null when there is
 * none, a role repeats, a bonus is outside the limits, there are too many rules, or any other
 * text is left over.
 */
export function parseBonusList(input: string): { roleId: string; bonus: number }[] | null {
  const rules: { roleId: string; bonus: number }[] = [];
  const seen = new Set<string>();
  let last = 0;
  for (const match of input.matchAll(bonusRule)) {
    if (!separators.test(input.slice(last, match.index))) return null;
    const roleId = match[1] as string;
    const bonus = Number(match[2]);
    if (seen.has(roleId) || bonus < giveaway.minBonus || bonus > giveaway.maxBonusPerRole) {
      return null;
    }
    seen.add(roleId);
    rules.push({ roleId, bonus });
    if (rules.length > giveaway.maxBonusRules) return null;
    last = match.index + match[0].length;
  }
  if (rules.length === 0 || !separators.test(input.slice(last))) return null;
  return rules;
}

/**
 * A repeat choice in milliseconds: `daily`, `weekly` or `monthly` (30 days), and 0 for `off`.
 * Null for anything else.
 */
export function parseRepeat(choice: string): number | null {
  const key = choice.trim().toLowerCase();
  if (key === 'off') return 0;
  return Object.hasOwn(giveaway.repeatEveryMs, key)
    ? giveaway.repeatEveryMs[key as RepeatChoice]
    : null;
}

/** How a repeat interval reads: `daily`, `weekly`, `monthly`, or `every <duration>`. */
export function repeatText(everyMs: number): string {
  for (const [choice, ms] of Object.entries(giveaway.repeatEveryMs)) {
    if (ms === everyMs) return choice;
  }
  return `every ${durationText(everyMs)}`;
}

/** Coins per winner, when both they and the total over every winner are within the limits. */
export function parseCoinPrize(coins: number, winners: number): number | null {
  return Number.isSafeInteger(coins) &&
    coins >= giveaway.minCoinPrize &&
    coins <= giveaway.maxCoinPrize &&
    coins * winners <= giveaway.maxCoinPrizeTotal
    ? coins
    : null;
}
