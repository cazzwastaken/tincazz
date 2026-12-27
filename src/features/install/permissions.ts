import { PermissionFlagsBits } from 'discord.js';

/** What a missing permission blocks, in the order the setup card and welcome list them. */
export const permissionAreas = {
  core: 'Logs, panels and replies',
  moderation: 'Moderation',
  protection: 'Protection',
  members: 'Members and roles',
  community: 'Games and community',
  tickets: 'Tickets',
} as const;

export type PermissionArea = keyof typeof permissionAreas;

export interface BotPermission {
  bit: bigint;
  /** The server-level name, as staff and the README call it. */
  name: string;
  areas: readonly PermissionArea[];
}

/**
 * Every server-level permission the bot uses, and nothing else: the invite link asks for exactly
 * these. The README's "Add it to your server" table says what each one is for and shows the
 * integer; `test/bot-permissions.test.ts` keeps it in step.
 */
export const botPermissions: readonly BotPermission[] = [
  // Seeing channels at all: `?` commands, logs, panels and everything else posted in a channel.
  { bit: PermissionFlagsBits.ViewChannel, name: 'View Channels', areas: ['core'] },
  { bit: PermissionFlagsBits.SendMessages, name: 'Send Messages', areas: ['core'] },
  // Replies in threads; `/lock` denies it, which Discord allows only to a bot that has it.
  {
    bit: PermissionFlagsBits.SendMessagesInThreads,
    name: 'Send Messages in Threads',
    areas: ['core', 'moderation', 'tickets'],
  },
  // AI chat answers (plain text without it).
  { bit: PermissionFlagsBits.EmbedLinks, name: 'Embed Links', areas: ['community'] },
  // Image results, Hall of Fame copies, message log uploads, ticket transcripts.
  {
    bit: PermissionFlagsBits.AttachFiles,
    name: 'Attach Files',
    areas: ['moderation', 'community', 'tickets'],
  },
  // The honeypot's reaction to staff, AI chat's busy reaction.
  {
    bit: PermissionFlagsBits.AddReactions,
    name: 'Add Reactions',
    areas: ['protection', 'community'],
  },
  // Replying to a message, `/purge`, message logs, the Hall of Fame and giveaways.
  { bit: PermissionFlagsBits.ReadMessageHistory, name: 'Read Message History', areas: ['core'] },
  // `/lock`, `/role`, the join gate, role panels, anti-nuke's quarantine, auto- and always-roles,
  // the jackpot, giveaway winner roles, the role shop.
  {
    bit: PermissionFlagsBits.ManageRoles,
    name: 'Manage Roles',
    areas: ['moderation', 'protection', 'members', 'community'],
  },
  // `/ban`, `/unban`, `/raid ban`, timed bans, ban escalation, accepted appeals, honeypot softbans.
  { bit: PermissionFlagsBits.BanMembers, name: 'Ban Members', areas: ['moderation', 'protection'] },
  // `/kick`, kick escalation, the join gate's age kick.
  {
    bit: PermissionFlagsBits.KickMembers,
    name: 'Kick Members',
    areas: ['moderation', 'protection'],
  },
  // `/timeout`, `/untimeout`, timeout escalation (Timeout Members in Discord's role settings).
  { bit: PermissionFlagsBits.ModerateMembers, name: 'Moderate Members', areas: ['moderation'] },
  // `/purge` and the honeypot.
  {
    bit: PermissionFlagsBits.ManageMessages,
    name: 'Manage Messages',
    areas: ['moderation', 'protection'],
  },
  // `/slowmode`, renaming the honeypot, ticket channels.
  {
    bit: PermissionFlagsBits.ManageChannels,
    name: 'Manage Channels',
    areas: ['moderation', 'protection', 'tickets'],
  },
  // Locking and archiving ticket threads.
  { bit: PermissionFlagsBits.ManageThreads, name: 'Manage Threads', areas: ['tickets'] },
  // Only so `/lock` can deny it.
  {
    bit: PermissionFlagsBits.CreatePublicThreads,
    name: 'Create Public Threads',
    areas: ['moderation'],
  },
  // Ticket threads, and `/lock` denies it.
  {
    bit: PermissionFlagsBits.CreatePrivateThreads,
    name: 'Create Private Threads',
    areas: ['moderation', 'tickets'],
  },
  // Mod log cards for actions made outside Tincazz, deleters, hand-lifted timed bans, anti-nuke.
  {
    bit: PermissionFlagsBits.ViewAuditLog,
    name: 'View Audit Log',
    areas: ['moderation', 'protection'],
  },
  // `/raid` (Discord asks for it to pause invites or DMs and for a bulk ban), and AutoMod events
  // for the mod log.
  { bit: PermissionFlagsBits.ManageGuild, name: 'Manage Server', areas: ['moderation'] },
];

/** The permission integer of the invite link. */
export const botPermissionBits = botPermissions.reduce((bits, { bit }) => bits | bit, 0n);

/** The link that adds the bot with its commands and exactly the permissions it uses. */
export function inviteUrl(applicationId: string): string {
  const query = new URLSearchParams({
    client_id: applicationId,
    scope: 'bot applications.commands',
    permissions: botPermissionBits.toString(),
  });
  return `https://discord.com/oauth2/authorize?${query}`;
}

/** The permissions the bot uses but lacks at server level, in list order. */
export function missingBotPermissions(permissions: { has(bit: bigint): boolean }): BotPermission[] {
  return botPermissions.filter(({ bit }) => !permissions.has(bit));
}

/** Missing permissions grouped by what they block; an area with nothing missing is left out. */
export function missingByArea(
  missing: readonly BotPermission[],
): { area: PermissionArea; label: string; names: string[] }[] {
  return (Object.keys(permissionAreas) as PermissionArea[]).flatMap((area) => {
    const names = missing.filter(({ areas }) => areas.includes(area)).map(({ name }) => name);
    return names.length > 0 ? [{ area, label: permissionAreas[area], names }] : [];
  });
}
