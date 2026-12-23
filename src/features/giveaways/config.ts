const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;

export const giveaway = {
  /** The Enter button's emoji, and the reaction old giveaways were entered with. */
  emoji: '🎉',
  maxPrizeLength: 100,
  maxDescriptionLength: 600,
  /** Longest duration text read, so a pasted wall of text fails early. */
  maxDurationLength: 20,
  minDurationMs: minute,
  maxDurationMs: 30 * day,
  /** A drop that is not given a duration closes after a day. */
  dropDurationMs: day,
  minWinners: 1,
  maxWinners: 25,
  minStartInMs: minute,
  maxStartInMs: 30 * day,
  minClaimWithinMs: 10 * minute,
  maxClaimWithinMs: 7 * day,
  /** Bounds of the minimum account age and of the minimum time in the server. */
  minAgeMs: hour,
  maxAgeMs: 365 * day,
  /** Most roles in each of the required, blocked and bypass lists. */
  maxRolesPerList: 5,
  maxBonusRules: 5,
  minBonus: 1,
  maxBonusPerRole: 10,
  /** A member's weight is 1 plus their bonus entries, capped at this many bonus entries. */
  maxBonusTotal: 25,
  /**
   * The loyalty bonus: up to 2 extra entries, so the most loyal member has 3 times the entries of a
   * new silent one. Shares are in hundredths of an entry (`unit`). Time counts most, so someone new
   * cannot chat their way past the regulars.
   */
  loyalty: {
    unit: 100,
    points: { tenure: 80, messages: 60, during: 60 },
    tenureTargetMs: 365 * day,
    messagesTarget: 1000,
    /** Messages during the giveaway for that whole share: this many an hour, within the bounds. */
    duringPerHour: 1,
    minDuringTarget: 5,
    maxDuringTarget: 50,
    /** From this many entrants, the bonuses added up for the odds in Details are kept a while. */
    totalsCacheEntrants: 500,
    totalsCacheMs: minute,
  },
  /** Scheduled, publishing and open giveaways a server may have at once. */
  maxLivePerServer: 25,
  maxEntries: 50_000,
  /**
   * Picks refused at a draw (each one member lookup) before the draw lists the server's members
   * instead, so a pool of mostly ineligible entrants cannot hold a sync slot for one request each.
   */
  maxRefusedPicks: 100,
  /** Members per page of the server's member list (Discord's maximum). */
  memberPageSize: 1000,
  minCoinPrize: 1,
  /** Coins per winner. */
  maxCoinPrize: 1_000_000,
  /** Coins over every winner of one giveaway. */
  maxCoinPrizeTotal: 5_000_000,
  repeatEveryMs: { daily: day, weekly: 7 * day, monthly: 30 * day },
  /** How many times a claim deadline redraws unclaimed winners before they are left alone. */
  maxClaimRedraws: 3,
  entrantsPageSize: 10,
  /** Hex digits of the entry pool fingerprint shown on the ended card. */
  fingerprintLength: 12,
  /** A winner is DMed only this soon after the draw, so turning DMs on never reaches old draws. */
  dmWindowMs: day,
  /** Entries are kept this long after a giveaway ends, then pruned. */
  entryRetentionMs: 30 * day,
  /** A card older than this is an old message for Discord, whose edits are rate limited (30046). */
  oldCardMs: hour,
  /** The least time between two edits of an old card. */
  oldCardRefreshMs: 3 * minute,
  labels: {
    enter: 'Enter',
    grab: 'Grab it',
    leave: 'Leave',
    entrants: 'Entrants',
    details: 'Details',
    claim: 'Claim',
    jump: 'Jump to giveaway',
  },
  buttonEmoji: {
    enter: '🎉',
    grab: '🎁',
    leave: '🚪',
    entrants: '👥',
    details: 'ℹ️',
    claim: '🏆',
  },
  scanMs: 1000,
  debounceMs: 3000,
  retryMs: minute,
  publishRetryMs: 5_000,
  accessRetryMs: 5 * minute,
  maxAccessRetryMs: 60 * minute,
  maxConcurrentSyncs: 4,
} as const;

/** The most extra entries the loyalty bonus gives. */
export const maxLoyaltyEntries =
  Object.values(giveaway.loyalty.points).reduce((sum, points) => sum + points, 0) /
  giveaway.loyalty.unit;

export type RepeatChoice = keyof typeof giveaway.repeatEveryMs;
export const repeatChoices = Object.keys(giveaway.repeatEveryMs) as RepeatChoice[];

export const giveawayDurationHint =
  'Use a duration from 1 minute to 30 days, such as 12 hours or 1 day.';
export const giveawayStartInHint =
  'Start the giveaway from 1 minute to 30 days from now, such as `2h`, `1d 12h` or `1w`.';
export const giveawayClaimHint =
  'Give winners from 10 minutes to 7 days to claim, such as `30m`, `12h` or `2d`.';
export const giveawayAgeHint =
  'Use an age from 1 hour to 365 days, such as `12h`, `7d`, `2w` or `30d`.';
export const giveawayWinnersHint = `Pick from ${giveaway.minWinners} to ${giveaway.maxWinners} winners.`;
export const giveawayDescriptionHint = `Keep the description to ${giveaway.maxDescriptionLength} characters, with some text in it.`;
export const giveawayRoleListHint = `Mention up to ${giveaway.maxRolesPerList} roles, such as \`@Booster @Patron\`, and nothing else.`;
export const giveawayBonusHint = `Give up to ${giveaway.maxBonusRules} roles ${giveaway.minBonus} to ${giveaway.maxBonusPerRole} extra entries each, such as \`@Booster=2 @Patron=5\`.`;
export const giveawayCoinsHint = `Give from ${giveaway.minCoinPrize.toLocaleString('en-US')} to ${giveaway.maxCoinPrize.toLocaleString('en-US')} coins per winner, and at most ${giveaway.maxCoinPrizeTotal.toLocaleString('en-US')} over every winner.`;
