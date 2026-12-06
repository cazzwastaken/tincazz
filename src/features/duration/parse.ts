export type DurationUnits = Readonly<Record<string, number>>;

export interface DurationRules {
  /** Unit names, in lower case, to their length in milliseconds. */
  units: DurationUnits;
  minMs: number;
  maxMs: number;
  /** Most digits in the number. Default: no limit. */
  maxDigits?: number;
  /** Which spaces may sit between the number and the unit. Default: any. */
  gap?: 'any' | 'space-or-tab';
  /** Longest input accepted before trimming, so a pasted wall of text fails early. */
  maxLength?: number;
}

/**
 * Reads one number and one unit, such as `30m`, `12 hours` or `2w`, case-insensitively and with
 * surrounding spaces ignored. Combinations such as `1h30m` are not accepted. Returns null when the
 * text does not match or the length falls outside the bounds.
 */
export function parseDuration(text: string, rules: DurationRules): number | null {
  if (rules.maxLength !== undefined && text.length > rules.maxLength) return null;
  const digits = rules.maxDigits === undefined ? '+' : `{1,${rules.maxDigits}}`;
  const gap = rules.gap === 'space-or-tab' ? '[ \\t]*' : '\\s*';
  const match = new RegExp(`^(\\d${digits})${gap}([a-z]+)$`).exec(text.trim().toLowerCase());
  const unit = match?.[2] === undefined ? undefined : rules.units[match[2]];
  if (!match?.[1] || unit === undefined) return null;
  const ms = Number(match[1]) * unit;
  return ms >= rules.minMs && ms <= rules.maxMs ? ms : null;
}

const second = 1000;
const minute = 60 * second;
const hour = 60 * minute;
const day = 24 * hour;
const week = 7 * day;

export const durationUnits = {
  second: { s: second, sec: second, secs: second, second, seconds: second },
  minute: { m: minute, min: minute, mins: minute, minute, minutes: minute },
  hour: { h: hour, hr: hour, hrs: hour, hour, hours: hour },
  day: { d: day, day, days: day },
  week: { w: week, wk: week, wks: week, week, weeks: week },
} as const satisfies Record<string, DurationUnits>;

const largestFirst = [
  ['week', week],
  ['day', day],
  ['hour', hour],
  ['minute', minute],
  ['second', second],
] as const;

/** A length in the largest unit it fills exactly, such as `2 weeks` or `90 minutes`. */
export function durationText(ms: number): string {
  if (ms <= 0) return 'off';
  for (const [name, size] of largestFirst) {
    if (ms % size === 0) {
      const count = ms / size;
      return `${count.toLocaleString('en-US')} ${name}${count === 1 ? '' : 's'}`;
    }
  }
  return `${ms} ms`;
}
