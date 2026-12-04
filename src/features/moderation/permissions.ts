import { PermissionFlagsBits } from 'discord.js';

/** What each server-level bot permission is needed for, for the settings view. */
const needs = [
  [PermissionFlagsBits.BanMembers, 'Ban Members', '`/mod ban` and `unban`, the honeypot'],
  [PermissionFlagsBits.KickMembers, 'Kick Members', '`/mod kick`'],
  [PermissionFlagsBits.ModerateMembers, 'Moderate Members', '`/mod timeout` and `untimeout`'],
  [PermissionFlagsBits.ManageMessages, 'Manage Messages', '`/mod-channel purge`'],
  [PermissionFlagsBits.ManageChannels, 'Manage Channels', '`/mod-channel slowmode`'],
  [
    PermissionFlagsBits.ManageRoles,
    'Manage Roles',
    '`/mod-channel lock`, auto-roles, always-roles and the jackpot role',
  ],
  [
    PermissionFlagsBits.ViewAuditLog,
    'View Audit Log',
    'cards for kicks, bans and timeouts made outside Tincazz',
  ],
  [PermissionFlagsBits.ManageGuild, 'Manage Server', 'AutoMod cards'],
] as const;

export interface MissingPermission {
  name: string;
  blocks: string;
}

/** The moderation permissions the bot lacks at server level, each with what it blocks. */
export function missingModerationPermissions(permissions: {
  has(bit: bigint): boolean;
}): MissingPermission[] {
  return needs
    .filter(([bit]) => !permissions.has(bit))
    .map(([, name, blocks]) => ({ name, blocks }));
}
