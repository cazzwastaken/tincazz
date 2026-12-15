import { PermissionFlagsBits } from 'discord.js';

export const honeypotConfig = {
  deleteMessageSeconds: 3600,
  staffPermission: PermissionFlagsBits.ManageMessages,
  cooldownMs: 60_000,
  /** How long staff who post in the honeypot wait for another explanation DM. */
  notifyCooldownMs: 600_000,
  cardDebounceMs: 3_000,
  dmTimeoutMs: 2_000,
  /** Honeypot DMs the bot sends across every server: at most `max` per `windowMs`. */
  dmBudget: [
    { max: 10, windowMs: 10_000 },
    { max: 40, windowMs: 60_000 },
  ],
  readyStaggerMs: 1_000,
  emoji: '🍯',
  banReason: 'Honeypot: posted in the honeypot channel',
  unbanReason: 'Honeypot: softban, unbanned right away',
  /**
   * The least time between two renames by the bot. Discord allows two renames of a channel per
   * 10 minutes, renames by staff included; one per 10 minutes leaves them room.
   */
  renameCooldownMs: 600_000,
  /** Pause between two servers' renames in the hourly rotation. */
  renameStaggerMs: 2_000,
  rotationReason: 'Honeypot: scheduled rename from the name list',
  /**
   * Scheduled renames in a row Discord gave no answer to (`unknown`) before staff get the
   * `honeypot_rotation_blocked` alert: one is an outage, a steady run of them is not.
   */
  unconfirmedRenamesBeforeAlert: 3,
} as const;

export const honeypotCopy = {
  heading: 'DO NOT SEND MESSAGES IN THIS CHANNEL',
  body: 'This channel is used to catch spam bots. Any messages sent here will result in a **softban**.',
} as const;
