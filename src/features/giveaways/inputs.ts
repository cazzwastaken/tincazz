import { durationUnits, parseDuration } from '../duration/index.js';
import { giveaway } from './config.js';

// Only the full names and the single letters, as before the parsers were shared.
const { m, minute, minutes } = durationUnits.minute;
const { h, hour, hours } = durationUnits.hour;
const { d, day, days } = durationUnits.day;
const units = { m, minute, minutes, h, hour, hours, d, day, days };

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
