import { type DurationRules, durationUnits } from '../duration/index.js';

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;

/** Bounds and pacing of reminders. The commands enforce the delay, interval and text bounds. */
export const reminderLimits = {
  /** Shorter is not a reminder. */
  minDelayMs: minute,
  /** Same ceiling as a timed ban. */
  maxDelayMs: 365 * day,
  /** Recurring spam bound. */
  minIntervalMs: hour,
  maxIntervalMs: 365 * day,
  /** Fits a card; the modal and slash option enforce it too. */
  maxTextLength: 500,
  /** Counts the `pending` rows of a user, across every server. */
  maxPendingPerUser: 25,
  /** A delivered or failed row is kept this long (snooze still has the text), then pruned. */
  keepDeliveredMs: 7 * day,
  /** The timer re-reads the next due row at least this often. */
  maxSleepMs: hour,
  /** Rows handled per wake; the timer wakes again at once while more is due. */
  perWake: 20,
  /** Pause between sends, gentle on rate limits. */
  gapMs: 250,
  /** The first wait after a transient failure, doubling with each try. */
  retryMs: minute,
  /** Tries of one fire: then a one-off is marked failed and a recurring one skips that fire. */
  maxTries: 5,
  /** The snooze button set. */
  snoozesMs: [10 * minute, hour, day],
} as const;

const units = {
  ...durationUnits.second,
  ...durationUnits.minute,
  ...durationUnits.hour,
  ...durationUnits.day,
  ...durationUnits.week,
};

/** When a reminder first fires: `in` of `/remind set`, the `?remind` duration, the modal. */
export const reminderDelayRules: DurationRules = {
  units,
  minMs: reminderLimits.minDelayMs,
  maxMs: reminderLimits.maxDelayMs,
  maxDigits: 6,
  maxLength: 40,
};

/** How often a recurring reminder repeats: `every` of `/remind set`. */
export const reminderIntervalRules: DurationRules = {
  units,
  minMs: reminderLimits.minIntervalMs,
  maxMs: reminderLimits.maxIntervalMs,
  maxDigits: 6,
  maxLength: 40,
};
