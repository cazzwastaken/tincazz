export const raidLimits = {
  /** Discord's own limit for one bulk ban. A longer list is refused, never cut. */
  maxTargets: 200,
  /** Discord's own limit for a slash command's text option. */
  inputLength: 6000,
  /** Members one gateway request may ask for by ID. */
  membersPerRead: 100,
  /** How long Discord may take to say which targets are members, before the ban is refused. */
  memberReadMs: 15_000,
  /** Bans per page of the ban list. */
  bansPerRead: 1000,
  /** Users named per group on a card before it just counts the rest. */
  usersShown: 15,
  /** Unreadable entries quoted in the prompt, and how much of each. */
  invalidShown: 8,
  invalidLength: 30,
  /** How much of the reason the prompt repeats. */
  reasonShown: 200,
} as const;
