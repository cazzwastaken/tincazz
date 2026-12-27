/** The lowest price of anything sold: above what one bailout pays (375), so it can't buy an item. */
export const minPrice = 500;

/**
 * Saves the daily streak over one missed UTC day; a member holds at most one. Saving a capped
 * streak is worth 1,575 daily coins over the six days a new one takes to grow back, and up to 550
 * more per daily bailout: 2,125 with one a day, which the price stays above. Bailouts open every 30
 * minutes, so with two or more a day a saved streak is worth more than the price. That is no loop:
 * nobody with a freeze earns more than by claiming every day (`test/shop-freeze.test.ts`).
 */
export const streakFreeze = { price: 2_500 } as const;

const hour = 60 * 60_000;
const day = 24 * hour;

export const shopRoles = {
  /** One select menu. */
  maxItems: 25,
  maxPrice: 10_000_000,
  minDurationMs: hour,
  maxDurationMs: 365 * day,
  /** How far ahead renewing can take a role. */
  maxAheadMs: 730 * day,
} as const;

export const shopRoleTimerLimits = {
  /** The longest sleep, so a clock change or a missed re-arm is caught within the hour. */
  maxSleepMs: hour,
  /** How long a purchase may wait for its request before it is read again instead. */
  claimMs: 2 * 60_000,
  /** The wait before reading a member after an unclear answer, so a late request has landed. */
  settleAfterMs: 20_000,
  /** When to try again after a failed read or write, or in a server that is unavailable. */
  retryMs: 5 * 60_000,
  /** When to try again while Discord or anti-nuke does not let the role be taken back. */
  blockedRetryMs: hour,
  /** Pause after a write, so a backlog can't flood Discord. */
  gapMs: 1_000,
  /** Rows handled per wake; the timer wakes again at once while more are due. */
  perWake: 25,
};
