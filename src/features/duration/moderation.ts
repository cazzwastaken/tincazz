import { durationUnits, parseDuration } from './parse.js';

const units = {
  ...durationUnits.second,
  ...durationUnits.minute,
  ...durationUnits.hour,
  ...durationUnits.day,
  ...durationUnits.week,
};

/** Bounds for the durations staff type in the moderation commands. */
export const moderationDurations = {
  units,
  /** Discord's own limit for a timeout. */
  timeout: { minMs: 60_000, maxMs: 28 * 86_400_000 },
  /** A timed ban: Tincazz lifts it itself, so the year is its own limit. */
  ban: { minMs: 60_000, maxMs: 365 * 86_400_000 },
  /** Discord's own limit for slowmode, 6 hours; 0 turns it off. */
  slowmode: { minMs: 0, maxMs: 6 * 3_600_000 },
  /** Discord's own limit for pausing invites and DMs (`/raid pause`). */
  pause: { minMs: 60_000, maxMs: 24 * 3_600_000 },
} as const;

export type ModerationDurationKind = 'timeout' | 'ban' | 'slowmode' | 'pause';

export const moderationDurationHints: Record<ModerationDurationKind, string> = {
  timeout: 'A timeout must be between 1 minute and 28 days, such as `30m`, `12h`, `7d` or `2w`.',
  ban: 'A timed ban must be between 1 minute and 365 days, such as `30m`, `12h`, `7d` or `2w`.',
  slowmode:
    'Choose slowmode from `off` up to 6 hours, in seconds or as a duration such as `10s`, `5m` or `1h`.',
  pause: 'A pause must be between 1 minute and 24 hours, such as `30m`, `2h` or `1d`.',
};

/** Milliseconds, or null when the text is not a duration this kind accepts. */
export function parseModerationDuration(text: string, kind: ModerationDurationKind): number | null {
  const { minMs, maxMs } = moderationDurations[kind];
  const value = text.trim().toLowerCase();
  if (kind === 'slowmode') {
    if (value === 'off') return 0;
    // The option used to take seconds, so a bare number still means seconds.
    if (/^\d{1,6}$/.test(value)) {
      const ms = Number(value) * 1000;
      return ms <= maxMs ? ms : null;
    }
  }
  return parseDuration(value, { units, minMs, maxMs, maxDigits: 6 });
}
