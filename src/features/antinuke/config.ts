import { dangerousPermissions } from '../settings/config.js';

export const antinukeLimits = {
  /** Actions in the window that trigger a response, when `/antinuke enable` leaves it out. */
  defaultThreshold: 5,
  minThreshold: 2,
  maxThreshold: 50,
  /** The window's length in seconds, when `/antinuke enable` leaves it out. */
  defaultWindowSeconds: 60,
  minWindowSeconds: 10,
  maxWindowSeconds: 600,
  /** Trusted users and bots per server. */
  maxTrusted: 25,
  /** Executors tracked per server; past this the oldest are forgotten. */
  maxActorsPerGuild: 500,
  /** Audit entry IDs remembered per server, to count each entry once. */
  maxSeenPerGuild: 2_000,
  /** Recent role regrant alerts remembered across servers, to skip duplicate audit deliveries. */
  maxSeenRegrants: 2_000,
  /** Users named per quarantine group in `/antinuke status`. */
  quarantinesShown: 15,
  /** Roles named on an alert before it just counts the rest. */
  rolesShown: 15,
};

/**
 * The permissions quarantine takes away: the same set auto-roles and always-roles refuse, so
 * neither can hand a quarantined role straight back.
 */
export const antinukePermissions = dangerousPermissions;

/** Starts every audit reason anti-nuke sends, so its role writes are never retried. */
export const antinukeAuditPrefix = 'Tincazz anti-nuke';
export const antinukeRestoreReason = `${antinukeAuditPrefix}: restored by authorized staff`;
