import { PermissionFlagsBits } from 'discord.js';

export const appealLimits = {
  /** The longest appeal a banned user can write. */
  textMax: 1_000,
  /** The shortest, so an empty or one-word form is not sent to staff. */
  textMin: 20,
  /** The longest reason staff can give with a denial. */
  denyReasonMax: 500,
  /**
   * A claim whose card was never posted (the bot stopped between the two) is taken over by the
   * user's next submission after this long.
   */
  abandonedClaimMs: 5 * 60_000,
  /** How long a DM to the user may take before it counts as not delivered. */
  dmTimeoutMs: 3_000,
};

/** What the bot needs in the appeals channel to post and update appeal cards. */
export const appealsChannelPermissions = [
  [PermissionFlagsBits.ViewChannel, 'View Channel'],
  [PermissionFlagsBits.SendMessages, 'Send Messages'],
] as const;
