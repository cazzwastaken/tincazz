import { durationText } from '../duration/index.js';

/** How long a purchase lasts, after a price: `for 30 days` or `for good`. */
export const shopDurationText = (durationMs: number | null) =>
  durationMs === null ? 'for good' : `for ${durationText(durationMs)}`;

/** Until when a purchase lasts: a date, or `for good`. */
export const untilText = (expiresAt: number | null) =>
  expiresAt === null ? 'for good' : `until <t:${Math.floor(expiresAt / 1000)}:f>`;
