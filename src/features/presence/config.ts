/**
 * How often the bot moves to the next status line, and for how long a counted total is reused
 * before it is counted again (the count reads every spin of the day).
 */
export const presence = { rotateEveryMs: 30_000, spinsRefreshMs: 300_000 } as const;
