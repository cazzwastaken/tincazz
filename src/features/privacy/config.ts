export const privacyExport = {
  /** Between two exports of one user. Given back when no file was delivered. */
  cooldownMs: 10 * 60_000,
  /** Exports built at once, for everyone together: each holds up to `maxFileBytes` twice over. */
  maxConcurrent: 2,
  /** Rows read in one query, with a turn of the event loop after each. */
  pageRows: 500,
  /**
   * Largest file sent. Discord takes 10 MB; the rest is room for what the compressor still holds
   * when the limit is checked.
   */
  maxFileBytes: 9_000_000,
  /**
   * Most JSON written, compressed or not. Game rows compress about five times, so this much stays
   * under `maxFileBytes`, and it bounds how long one export can take (a few seconds).
   */
  maxTextBytes: 40_000_000,
} as const;

export type ExportLimits = { [Key in keyof typeof privacyExport]: number };
