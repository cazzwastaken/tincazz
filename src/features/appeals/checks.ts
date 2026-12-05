import { ChannelType, type GuildMember, PermissionFlagsBits, type Role } from 'discord.js';
import type { DbOrTx } from '../../db/index.js';
import { auditReason, getCase, type ModerationCase } from '../moderation/cases.js';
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
  already: 'You already appealed this ban. Staff will decide on it.',
  posting: 'Your appeal is saved. I’m still checking delivery; wait a few minutes and try again.',
  postUncertain:
    "Your appeal is saved, but I couldn't confirm delivery. Wait a few minutes and use the Appeal button again to check.",
  deliveryUnknown: "I couldn't confirm delivery. Use the Appeal button again to check your appeal.",
  recoveryUnavailable:
    "Your appeal is saved, but I couldn't check the original channel or card. Ask staff to restore my View Channel and Read Message History permissions before you retry. I won't send a duplicate.",
  recoveryIncomplete:
    "Your appeal is saved, but there are too many messages to check safely. Ask staff to find the original appeal in the appeals channel and review it manually. I won't send a duplicate.",
  recoveryLegacy:
    "Your appeal is saved, but I don't know where it was originally sent. Ask staff to check for it manually; I won't send a duplicate.",
  repostFailed:
    "Your original appeal is saved, but I couldn't deliver it to the current appeals channel. Ask staff to check the channel, then try again.",
  decided: 'Your appeal of this ban was already decided.',
  tooShort: `Write at least ${appealLimits.textMin} characters, so staff know why the ban should be lifted.`,
  postFailed:
    "I couldn't deliver your appeal to the server's staff right now. Try again later; your appeal was not saved.",
  sent: "Your appeal was sent to the server's staff. You'll get a DM with their decision if I can still reach you.",
};

/** A later Discord ban for this user must not be confused with the appealed one. */
export function matchesAppealedBan(entry: ModerationCase, reason: string | null): boolean {
  return reason === auditReason(entry);
}

/** Why this user can't appeal this ban case, or the case when they can. Database only. */
export function appealableCase(
  db: DbOrTx,
  { guildId, caseId, interactionId }: AppealBanId,
  userId: string,
): { entry: ModerationCase } | { why: string } {
  if (!appealsChannelId(db, guildId)) return { why: appealReplies.off };
  const entry = getCase(db, guildId, caseId);
  if (entry?.action !== 'ban' || entry.interactionId !== interactionId) {
    return { why: appealReplies.notAppealable };
  }
  if (entry.targetId !== userId) return { why: appealReplies.notYours };
  if (entry.status === 'pending') return { why: appealReplies.pending };
  if (entry.status === 'failed') return { why: appealReplies.failed };
  if (banLiftedSince(db, guildId, userId, caseId)) return { why: appealReplies.lifted };
  return { entry };
}

/** An existing open card may need recovery; only an active attempt or decision stops a retry. */
function existingAppealProblem(appeal: Appeal | undefined, now: number): string | undefined {
  if (!appeal) return undefined;
  if (appeal.status !== 'open') return appealReplies.decided;
  if (
    appeal.messageId === null &&
    appeal.publishAttemptAt !== null &&
    appeal.publishAttemptAt > now - appealLimits.abandonedClaimMs
  )
    return appealReplies.posting;
  return undefined;
}

/** Both checks a banned user's press or form must pass, from the database. */
export function appealProblem(
  db: DbOrTx,
  id: AppealBanId,
  userId: string,
  now: number,
): { entry: ModerationCase; appeal?: Appeal } | { why: string } {
  const target = appealableCase(db, id, userId);
  if ('why' in target) return target;
  const appeal = getAppeal(db, id.guildId, id.caseId);
  if (appeal && appeal.userId !== userId) return { why: appealReplies.notYours };
  const why = existingAppealProblem(appeal, now);
  return why ? { why } : { ...target, appeal };
}

// Control characters other than newline and tab, and the invisible format characters (zero-width,
// bidirectional overrides) that can hide or reorder text on the card.
const invisible = /[^\P{Cc}\n\t]|[\p{Bidi_Control}\u00AD\u200B-\u200F\u2060-\u2064\uFEFF]/gu;

/**
 * A user's free text made plain: invisible and control characters removed, tabs as spaces, runs of
 * spaces and of blank lines collapsed, trimmed and cut to `max` characters. Shown later through
 * `staffText`, which escapes Markdown and mention markup.
 */
export function plainText(raw: string, max: number): string {
  const text = raw
    .replace(/\r\n?|[\u2028\u2029]/gu, '\n')
    .replace(invisible, '')
    .replace(/\t/gu, ' ')
    .replace(/ {2,}/gu, ' ')
    .replace(/ *\n */gu, '\n')
    .replace(/\n{3,}/gu, '\n\n')
    .trim();
  // By code point, so a cut never leaves half a surrogate pair.
  const points = Array.from(text);
  return points.length > max ? points.slice(0, max).join('').trimEnd() : text;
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
