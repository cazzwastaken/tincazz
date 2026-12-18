import { ChannelType, type GuildMember, PermissionFlagsBits, type Role } from 'discord.js';
import type { DbOrTx } from '../../db/index.js';
import { auditReason, getCase, type ModerationCase } from '../moderation/cases.js';
import { appealStatusText } from './cards.js';
import { appealLimits, appealsChannelPermissions } from './config.js';
import type { AppealBanId } from './custom-ids.js';
import { type Appeal, appealsChannelId, banLiftedSince, getAppeal } from './store.js';

export const appealReplies = {
  off: "This server doesn't take appeals anymore.",
  notYours: "This button isn't for you.",
  notAppealable: "That ban can't be appealed.",
  pending: 'Your ban is still being applied. Try again in a moment.',
  failed: "That ban didn't go through, so there is nothing to appeal.",
  lifted: 'That ban has already been lifted.',
  notBanned: "You aren't banned from that server anymore.",
  banUnknown: "I couldn't check your ban right now. Try again in a moment.",
  banReplaced:
    "I couldn't match this button to your current ban. Ask the server's staff to review it.",
  serverGone: "I'm not in that server anymore, so I can't send your appeal.",
  already:
    "You already appealed this ban, and it is with the server's staff. Press **Appeal** again later to check on it.",
  posting:
    'Your appeal is saved. I’m still checking delivery; wait a few minutes and press **Appeal** again.',
  postUncertain:
    "Your appeal is saved, but I couldn't confirm delivery. Wait a few minutes and press **Appeal** again to check.",
  deliveryUnknown: "I couldn't confirm delivery. Press **Appeal** again to check your appeal.",
  noAppeal: "I couldn't find your appeal anymore. Press **Appeal** again to write one.",
  recoveryUnavailable:
    "Your appeal is saved, but I couldn't check the original channel or card. Ask staff to restore my View Channel and Read Message History permissions before you retry. I won't send a duplicate.",
  recoveryIncomplete:
    "Your appeal is saved, but there are too many messages to check safely. Ask staff to find the original appeal in the appeals channel and review it manually. I won't send a duplicate.",
  recoveryLegacy:
    "Your appeal is saved, but I don't know where it was originally sent. Ask staff to check for it manually; I won't send a duplicate.",
  repostFailed:
    "Your original appeal is saved, but I couldn't deliver it to the current appeals channel. Ask staff to check the channel, then try again.",
  tooShort: `Write at least ${appealLimits.textMin} characters, so staff know why the ban should be lifted.`,
  postFailed:
    "I couldn't deliver your appeal to the server's staff right now. Try again later; your appeal was not saved.",
  sent: "Your appeal was sent to the server's staff. You'll get a DM with their decision if I can still reach you; press **Appeal** again to check on it.",
};

/** A later Discord ban for this user must not be confused with the appealed one. */
export function matchesAppealedBan(entry: ModerationCase, reason: string | null): boolean {
  return reason === auditReason(entry);
}

/** The ban case an appeal ID names, when it is this user's Tincazz ban. Database only. */
function appealedBan(
  db: DbOrTx,
  { guildId, caseId, interactionId }: AppealBanId,
  userId: string,
): { entry: ModerationCase } | { why: string } {
  const entry = getCase(db, guildId, caseId);
  if (
    entry?.action !== 'ban' ||
    entry.importChannelId !== null ||
    entry.interactionId !== interactionId
  ) {
    return { why: appealReplies.notAppealable };
  }
  if (entry.targetId !== userId) return { why: appealReplies.notYours };
  return { entry };
}

/** Why this ban can't take a new appeal: appeals are off, or the ban isn't (or is no longer) in place. */
function newAppealProblem(db: DbOrTx, entry: ModerationCase): string | undefined {
  if (!appealsChannelId(db, entry.guildId)) return appealReplies.off;
  if (entry.status === 'pending') return appealReplies.pending;
  if (entry.status === 'failed') return appealReplies.failed;
  if (banLiftedSince(db, entry.guildId, entry.targetId, entry.id)) return appealReplies.lifted;
  return undefined;
}

/** Why this user can't start an appeal of this ban case, or the case when they can. Database only. */
export function appealableCase(
  db: DbOrTx,
  id: AppealBanId,
  userId: string,
): { entry: ModerationCase } | { why: string } {
  const ban = appealedBan(db, id, userId);
  if ('why' in ban) return ban;
  const why = newAppealProblem(db, ban.entry);
  return why ? { why } : ban;
}

/** The unban case an accepted appeal made, if any. */
export const appealUnban = (db: DbOrTx, appeal: Appeal) =>
  appeal.unbanCaseId === null ? undefined : getCase(db, appeal.guildId, appeal.unbanCaseId);

/**
 * Both checks a banned user's press or form must pass, from the database: their own ban, then
 * either no appeal yet (one must be possible now) or their open appeal, which stays checkable (and
 * its card recoverable) after appeals are turned off. A closed appeal answers with its outcome;
 * only an active delivery attempt holds an open one back.
 */
export function appealProblem(
  db: DbOrTx,
  id: AppealBanId,
  userId: string,
  now: number,
): { entry: ModerationCase; appeal?: Appeal } | { why: string; closed?: Appeal } {
  const ban = appealedBan(db, id, userId);
  if ('why' in ban) return ban;
  const appeal = getAppeal(db, id.guildId, id.caseId);
  if (!appeal) {
    const why = newAppealProblem(db, ban.entry);
    return why ? { why } : ban;
  }
  if (appeal.userId !== userId) return { why: appealReplies.notYours };
  if (appeal.status !== 'open') {
    return { why: appealStatusText(appeal, appealUnban(db, appeal)), closed: appeal };
  }
  if (
    appeal.messageId === null &&
    appeal.publishAttemptAt !== null &&
    appeal.publishAttemptAt > now - appealLimits.abandonedClaimMs
  )
    return { why: appealReplies.posting };
  if (banLiftedSince(db, id.guildId, userId, id.caseId)) return { why: appealReplies.lifted };
  return { ...ban, appeal };
}

export interface AppealsChannelLike {
  id: string;
  type: ChannelType;
  permissionsFor(subject: GuildMember | Role): { has(bit: bigint): boolean } | null;
}

/**
 * Why this channel can't take appeals, or undefined when it can: it must be a text or announcement
 * channel the bot can post in, and `@everyone` must not be able to read it, since appeals carry
 * ban reasons and the user's own words.
 */
export function appealsChannelProblem(
  channel: AppealsChannelLike,
  me: GuildMember,
  everyone: Role,
): string | undefined {
  if (channel.type !== ChannelType.GuildText && channel.type !== ChannelType.GuildAnnouncement) {
    return 'Pick a text or announcement channel.';
  }
  const everyoneView = channel.permissionsFor(everyone);
  // Unknown counts as readable: never post appeals where everyone might see them.
  if (!everyoneView || everyoneView.has(PermissionFlagsBits.ViewChannel)) {
    return `Everyone can read <#${channel.id}>. Pick a staff-only channel: appeals show ban reasons and what the banned user wrote.`;
  }
  const permissions = channel.permissionsFor(me);
  if (!appealsChannelPermissions.every(([bit]) => permissions?.has(bit))) {
    return `I need ${appealsChannelPermissions.map(([, name]) => name).join(' and ')} in <#${channel.id}>.`;
  }
  return undefined;
}
