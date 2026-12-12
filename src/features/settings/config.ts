import { PermissionFlagsBits } from 'discord.js';

export const autoRoles = { maxPerTarget: 10 } as const;

/** A role with any of these can't be an auto-role: it would hand out moderator powers on join. */
export const dangerousPermissions: bigint =
  PermissionFlagsBits.Administrator |
  PermissionFlagsBits.ManageGuild |
  PermissionFlagsBits.ManageRoles |
  PermissionFlagsBits.ManageChannels |
  PermissionFlagsBits.BanMembers |
  PermissionFlagsBits.KickMembers |
  PermissionFlagsBits.ManageMessages |
  PermissionFlagsBits.MentionEveryone |
  PermissionFlagsBits.ManageWebhooks |
  PermissionFlagsBits.ModerateMembers;

/**
 * What a role handed out by the bot (auto-role, always-role, jackpot role, `/role` bulk runs) or
 * by staff without the permission themselves may not carry: `dangerousPermissions` plus the
 * moderation powers around it (nicknames, threads, events, expressions, voice members, the audit
 * log). Anti-nuke keeps the narrower `dangerousPermissions`; the join gate role is stricter still.
 */
export const memberRoleForbiddenPermissions: bigint =
  dangerousPermissions |
  PermissionFlagsBits.ManageNicknames |
  PermissionFlagsBits.ManageThreads |
  PermissionFlagsBits.ManageEvents |
  PermissionFlagsBits.ManageGuildExpressions |
  PermissionFlagsBits.MuteMembers |
  PermissionFlagsBits.DeafenMembers |
  PermissionFlagsBits.MoveMembers |
  PermissionFlagsBits.ViewAuditLog;

/** At most this many channels can be listed for the games in one guild. */
export const gameChannels = { max: 25 } as const;
