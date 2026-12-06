import { PermissionFlagsBits } from 'discord.js';
import { dangerousPermissions } from '../settings/config.js';

/**
 * A verification role is given to anyone who presses a public button, so it may carry none of
 * these, on the role or through a channel overwrite: the auto-role set plus every other permission
 * that moderates members, messages, threads, events or expressions, or reads staff-only insight.
 * Checked when it is set and again at every press.
 */
export const gateRoleForbiddenPermissions: bigint =
  dangerousPermissions |
  PermissionFlagsBits.ManageNicknames |
  PermissionFlagsBits.ManageThreads |
  PermissionFlagsBits.ManageEvents |
  PermissionFlagsBits.CreateEvents |
  PermissionFlagsBits.ManageGuildExpressions |
  PermissionFlagsBits.CreateGuildExpressions |
  PermissionFlagsBits.MuteMembers |
  PermissionFlagsBits.DeafenMembers |
  PermissionFlagsBits.MoveMembers |
  PermissionFlagsBits.PrioritySpeaker |
  PermissionFlagsBits.ViewAuditLog |
  PermissionFlagsBits.ViewGuildInsights |
  PermissionFlagsBits.ViewCreatorMonetizationAnalytics |
  PermissionFlagsBits.PinMessages |
  PermissionFlagsBits.BypassSlowmode;

/** Channels named in a refusal about overwrites before it just counts the rest. */
export const gateOverwriteNames = 5;

export const gateLimits = {
  /** The largest minimum account age `/settings gate age` accepts. */
  maxAgeDays: 365,
  /** Gate kicks in one window that get their own case card; the rest are summarised. */
  cardsPerWindow: 3,
  /** Gate kicks DMed per window; past that, a raid's accounts are kicked without a DM. */
  dmsPerWindow: 10,
  /** The burst window, from the first gate kick in it. */
  windowMs: 60_000,
  /** Members named on a summary card before it just counts the rest. */
  summaryNames: 20,
  /** Debounce for panel edits. */
  panelDebounceMs: 2_000,
  /** Pause between servers when the panels are checked at startup. */
  readyStaggerMs: 1_000,
};

/** What the bot needs in the gate channel to keep the panel posted. */
export const gateChannelPermissions = [
  [PermissionFlagsBits.ViewChannel, 'View Channel'],
  [PermissionFlagsBits.SendMessages, 'Send Messages'],
] as const;

export const dayMs = 24 * 60 * 60_000;
