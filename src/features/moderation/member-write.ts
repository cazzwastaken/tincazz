import { container } from '@sapphire/framework';
import {
  DiscordAPIError,
  type Guild,
  type GuildMember,
  type MessageCreateOptions,
  RESTJSONErrorCodes,
} from 'discord.js';
import type { Db } from '../../db/index.js';
import { previousReceipt, userText } from './case-views.js';
import { finishCase, logCase, type ModerationCase, reserveCase, revokeWarning } from './cases.js';
import { classifyDiscordError } from './discord-errors.js';
import { type DiscordWrite, type Mutation, memberActions, notMember } from './member-actions.js';
import {
  fetchModerationTarget,
  isNativeMemberAction,
  nativeMemberPermissions,
  targetHierarchyProblem,
} from './member-authority.js';
import { dmSent, noticeMessage, sendNotice, unconfirmedDm } from './member-notify.js';

export type WriteContext = {
  db: Db;
  guild: Guild;
  actor: GuildMember;
  interactionId: string;
  botId: string;
};

/** The reply, or a DM still to send once the case is durable and the per-user guard is released. */
export type Receipt =
  | string
  | { text: string; recipient: GuildMember; message: MessageCreateOptions };

/** A ban of an already-banned user would only add a misleading case. Fail closed if unsure. */
async function existingBanProblem(guild: Guild, userId: string): Promise<string | undefined> {
  try {
    await guild.bans.fetch({ user: userId, force: true });
    return 'That user is already banned. No case was recorded.';
  } catch (error) {
    if (error instanceof DiscordAPIError && error.code === RESTJSONErrorCodes.UnknownBan) {
      return undefined;
    }
    return "I couldn't check whether that user is already banned. No action was taken.";
  }
}

async function applyDiscordCase(db: Db, entry: ModerationCase, write: DiscordWrite) {
  let status: 'applied' | 'failed' | 'unknown' = 'applied';
  let refusal = 'Discord rejected the action.';
  try {
    await write(entry);
  } catch (error) {
    if (classifyDiscordError(error) === 'refused' && error instanceof DiscordAPIError) {
      status = 'failed';
      if (error.code === RESTJSONErrorCodes.UnknownBan) {
        refusal = 'Discord says this user is not banned.';
      }
      if (error.code === RESTJSONErrorCodes.UnknownMember) refusal = notMember;
      if (
        error.code === RESTJSONErrorCodes.MissingPermissions ||
        error.code === RESTJSONErrorCodes.MissingAccess
      ) {
        refusal = 'Discord denied the action. Check my permissions and role position.';
      }
    } else {
      status = 'unknown';
    }
  }

  let saved: ModerationCase | undefined;
  try {
    saved = finishCase(db, entry.guildId, entry.id, status);
  } catch {
    // The Discord action cannot be rolled back merely because the local write failed.
    container.logger.error(
      `Could not save moderation outcome for case ${entry.guildId}/${entry.id}`,
    );
  }
  if (!saved) {
    // Without a saved outcome the row stays pending; the mod log keeps the only trace.
    void logCase(entry, { outcome: { kind: 'unsaved', status } });
    return `I couldn't save the result of case #${entry.id}. Check Discord’s audit log before trying again.`;
  }
  if (status === 'failed') return `${refusal} Case #${entry.id} (**failed**).`;
  if (status === 'unknown') {
    // The bot's own audit entries are ignored, so this card is the only trace in the mod log.
    void logCase(saved, { outcome: { kind: 'unconfirmed' } });
    return `Case #${entry.id} (**unconfirmed**): I couldn't confirm the result. Check Discord’s audit log before trying again.`;
  }
  return saved;
}

/** Checks, reserves the case, writes to Discord once and reports. Run under the per-user guard. */
export async function runMemberWrite(context: WriteContext, request: Mutation): Promise<Receipt> {
  const { guild, db, actor, botId, interactionId } = context;
  const { action, targetId, reason } = request;
  const spec = memberActions[action];
  if (targetId === actor.id) return "You can't target yourself.";
  if (targetId === guild.ownerId) return "You can't target the server owner.";
  if (targetId === botId) return "You can't target this bot.";

  const [bot, member] = await Promise.all([
    guild.members.fetch({ user: botId, force: true }).catch(() => undefined),
    fetchModerationTarget(guild, targetId),
  ]);
  if (!bot) return "I couldn't check my permissions and role in this server. No action was taken.";
  // Like the channel path: a timed-out bot refuses before reserving a case or sending a DM.
  if ((bot.communicationDisabledUntilTimestamp ?? 0) > Date.now()) {
    return "I'm timed out in this server, so I can't take moderation actions. No action was taken.";
  }
  if (isNativeMemberAction(action)) {
    const [permission, name] = nativeMemberPermissions[action];
    if (!bot.permissions.has(permission)) return `I need **${name}** in this server.`;
  }
  if (member === undefined) return "I couldn't verify whether that user is in this server.";
  if (member) {
    const problem = targetHierarchyProblem(actor, bot, member, action, guild.ownerId);
    if (problem) return problem;
  }
  const write = spec.write(guild, request, member);
  if (typeof write === 'string') return write;
  if (action === 'ban') {
    const problem = await existingBanProblem(guild, targetId);
    if (problem) return problem;
  }

  const createdAt = Date.now();
  const common = { guildId: guild.id, actorId: actor.id, interactionId, reason, createdAt };
  let entry: ModerationCase;
  try {
    if (request.action === 'revoke-warning') {
      const result = revokeWarning(db, { ...common, relatedCaseId: request.relatedCaseId });
      if (result.kind === 'already-revoked') return 'That warning has already been revoked.';
      if (result.kind === 'not-found') return 'That case is not a recorded warning in this server.';
      if (result.kind === 'duplicate') return previousReceipt(result.entry);
      entry = result.entry;
    } else {
      const result = reserveCase(db, {
        ...common,
        action,
        targetId,
        expiresAt: action === 'timeout' ? createdAt + request.durationMs : undefined,
        status: write ? undefined : 'applied',
      });
      if (!result.created) return previousReceipt(result.entry);
      entry = result.entry;
    }
  } catch {
    // A database error can include the reason/note as a SQL parameter. Don't log it.
    container.logger.error(
      `Could not record moderation interaction ${interactionId} in ${guild.id}`,
    );
    return "I couldn't record the case. No Discord action was sent.";
  }

  const { dm } = request;
  const message = (saved: ModerationCase) =>
    spec.dm &&
    noticeMessage({
      action: spec.dm,
      server: guild.name,
      caseId: saved.id,
      reason: saved.reason,
      includeReason: dm?.includeReason ?? false,
      until: saved.expiresAt,
    });
  let early = '';
  const dmMessage = message(entry);
  if (dm && dmMessage && member && !member.user.bot && spec.notifyFirst) {
    const sent = await sendNotice(member, dmMessage);
    early = sent ? dmSent : unconfirmedDm;
  }
  if (write) {
    const result = await applyDiscordCase(db, entry, write);
    if (typeof result === 'string') {
      return early === dmSent
        ? `${result} The member had already been sent the DM notice.`
        : result;
    }
    entry = result;
  }
  void logCase(
    entry,
    request.deleteHours > 0 ? { detail: { kind: 'ban-deletion', hours: request.deleteHours } } : {},
  );
  const text = `Case #${entry.id}: ${spec.applied(userText(targetId))}`;
  if (early) return `${text}${early}`;
  const finalMessage = message(entry);
  if (dm && finalMessage) {
    if (member && !member.user.bot) return { text, recipient: member, message: finalMessage };
    // Only worth saying when staff asked for the DM; by default a departed user simply gets none.
    if (dm.explicit) return `${text} No DM was sent: the target was not a current human member.`;
  }
  if (request.unusedIncludeReason) {
    return `${text} No DM was sent (DMs are off for this action), so \`include-reason\` had no effect.`;
  }
  return text;
}
