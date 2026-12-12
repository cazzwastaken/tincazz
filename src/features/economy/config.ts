export const startingBalance = 1_000;

export const daily = { base: 400, perStreakDay: 75, streakCap: 7 } as const;

/**
 * Paid with /daily: a share of the previous UTC day's net gamba, coinflip and dice losses, capped
 * at `max` and at `stakeShareBps` of that day's stakes. The stake cap keeps a single big losing bet
 * from paying more back than the games' edge takes: 10% of a lost all-or-nothing bet is far above
 * every edge (dice 1%, coinflip rake 3%, gamba 1.26% before the pot).
 */
export const cashback = { percent: 10, max: 1_000, stakeShareBps: 50 } as const;

/** A floor for broke players: the base plus a bonus while the daily streak is alive. */
export const bailout = {
  base: 200,
  perStreakDay: 25,
  belowBalance: 10,
  cooldownMs: 1_800_000,
} as const;

/** Hourly bonus: coins per full hour since the last collect, stacking up to `maxHours`. */
export const collect = { perHour: 25, maxHours: 12 } as const;

export const chatReward = { amount: 5, cooldownMs: 60_000 } as const;

export const admin = { maxAmount: 1_000_000, reasonMaxLength: 200 } as const;
