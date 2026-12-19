import { PermissionFlagsBits } from 'discord.js';

export const appealLimits = {
  /** The longest appeal a banned user can write. */
  textMax: 1_000,
  /** The shortest, so an empty or one-word form is not sent to staff. */
  textMin: 20,
  /** The longest reason staff can give with a denial. */
  denyReasonMax: 500,
  /** Let an interrupted send settle before trying to find its card in channel history. */
  abandonedClaimMs: 5 * 60_000,
  /** Bound recovery work in busy channels; hitting the cap is not evidence of absence. */
  historyPages: 5,
  historyPageSize: 100,
  /** Allow for a small difference between the bot's clock and Discord's. */
  historyClockSkewMs: 60_000,
  /** How long a DM to the user may take before it counts as not delivered. */
  dmTimeoutMs: 3_000,
  /**
   * An unban made in Discord while a Tincazz action holds that member's lock is checked again
   * this many times, this far apart, since Discord sends the event only once.
   */
  banRemovedTries: 5,
  banRemovedRetryMs: 2_000,
};

/** What the bot needs in the appeals channel to post and update appeal cards. */
export const appealsChannelPermissions = [
  [PermissionFlagsBits.ViewChannel, 'View Channel'],
  [PermissionFlagsBits.SendMessages, 'Send Messages'],
  [PermissionFlagsBits.ReadMessageHistory, 'Read Message History'],
] as const;
