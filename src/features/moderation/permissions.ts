import { PermissionFlagsBits } from 'discord.js';

/**
 * What each server-level bot permission is needed for, for the settings view. `action` permissions
 * block a staff command, which says so when used; `log` ones silently leave cards out of the mod log.
 */
const needs = [
  [
    PermissionFlagsBits.BanMembers,
    'Ban Members',
    '`/ban` and `/unban`, `/raid ban`, lifting timed bans, ban escalation, the honeypot, ban appeals',
    'action',
  ],
  [PermissionFlagsBits.KickMembers, 'Kick Members', '`/kick`, kick escalation', 'action'],
  [
    PermissionFlagsBits.ModerateMembers,
    'Moderate Members',
    '`/timeout` and `/untimeout`, timeout escalation',
    'action',
  ],
  [PermissionFlagsBits.ManageMessages, 'Manage Messages', '`/purge`', 'action'],
  [
    PermissionFlagsBits.ManageChannels,
    'Manage Channels',
    '`/slowmode`, renaming the honeypot',
    'action',
  ],
  [
    PermissionFlagsBits.ManageRoles,
    'Manage Roles',
    '`/lock`, auto-roles, always-roles and the jackpot role',
    'action',
  ],
  [
    PermissionFlagsBits.ViewAuditLog,
    'View Audit Log',
    'cards for kicks, bans and timeouts made outside Tincazz, and noticing a timed ban that staff lift or replace by hand',
    'log',
  ],
  // `/raid` says so when used, but AutoMod cards go missing silently, so the overview raises it.
  [
    PermissionFlagsBits.ManageGuild,
    'Manage Server',
    '`/raid pause` and `/raid ban`, and AutoMod cards in the mod log',
    'log',
  ],
] as const;

export interface MissingPermission {
  name: string;
  blocks: string;
  /** `log`: only matters while a mod log is set. `action`: a staff command refuses without it. */
  kind: 'action' | 'log';
}

/** The moderation permissions the bot lacks at server level, each with what it blocks. */
export function missingModerationPermissions(permissions: {
  has(bit: bigint): boolean;
}): MissingPermission[] {
  return needs
    .filter(([bit]) => !permissions.has(bit))
    .map(([, name, blocks, kind]) => ({ name, blocks, kind }));
}
