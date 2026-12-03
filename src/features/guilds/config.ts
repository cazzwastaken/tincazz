export const guildCleanup = {
  /** How long a server's data is kept after the bot is removed (30 days). */
  graceMs: 2_592_000_000,
  /** The job may always mark this many missing servers in one run... */
  safeMarks: 3,
  /** ...and more only while they are at most this share of the known servers not already marked. */
  maxMarkRatio: 0.2,
} as const;
