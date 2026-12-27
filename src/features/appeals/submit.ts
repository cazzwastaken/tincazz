import { container } from '@sapphire/framework';
import { type Client, type Guild, PermissionFlagsBits } from 'discord.js';
import type { Db } from '../../db/index.js';
import { track } from '../../shutdown.js';
import { correctedReasons } from '../moderation/case-edits.js';
import { classifyDiscordError } from '../moderation/discord-errors.js';
import { banState } from '../moderation/member-write.js';
import { plainText } from '../moderation/staff-text.js';
import { accents, cardReply } from '../ui/index.js';
import { alertAppealsBlocked, clearAppealsBlocked } from './alerts.js';
import {
  fetchCardChannel,
  findAppealCard,
  freshCardPermissions,
  refreshAppealCard,
} from './card-history.js';
import { appealCard, appealStatusText } from './cards.js';
import {
  appealProblem,
  appealReplies,
  appealsChannelProblem,
  appealUnban,
  matchesAppealedBan,
} from './checks.js';
import { appealLimits } from './config.js';
import type { AppealBanId } from './custom-ids.js';
import {
  type Appeal,
  appealsChannelId,
  appealsPingRoleId,
  attachAppealCard,
  claimAppeal,
  getAppeal,
  isLiftedAppeal,
  refuseAppealCard,
  retryAppealCard,
} from './store.js';

// Don't take over a claim while this process is still waiting for its Discord send to finish.
const submitting = new Set<string>();

/** A banned user's private answer, with its card color. */
export interface AppealAnswer {
  text: string;
  accent: number;
}

/** Who is appealing: the user of the DM interaction. */
export interface AppealUser {
  id: string;
  username?: string;
}

type Reply = string | { why: string; closed?: Appeal };

/** Green once the appeal reached staff, the brand color while it waits, red when it can't go on. */
function answer(reply: Reply): AppealAnswer {
  if (typeof reply !== 'string') {
    if (!reply.closed) return answer(reply.why);
    const accent = reply.closed.status === 'accepted' ? accents.win : accents.error;
    return { text: reply.why, accent };
  }
  if (reply === appealReplies.sent) return { text: reply, accent: accents.win };
  if (reply === appealReplies.already || reply === appealReplies.posting) {
    return { text: reply, accent: accents.brand };
  }
  return { text: reply, accent: accents.error };
}

/** What the Appeal button does. */
export type AppealPress =
  /** No appeal yet: open the form. */
  | { kind: 'form' }
  /** An open appeal: check on it, and post its card again if it went missing, with no form. */
  | { kind: 'check' }
  /** Answer at once: a refusal, or what came of this ban's appeal. */
  | ({ kind: 'answer' } & AppealAnswer);

/** Cache and database only: a form must be the first answer to the button. */
export function appealPress(
  client: Client,
  db: Db,
  id: AppealBanId,
  userId: string,
  now = Date.now(),
): AppealPress {
  const problem = appealProblem(db, id, userId, now);
  if ('why' in problem) return { kind: 'answer', ...answer(problem) };
  if (!client.guilds.cache.has(id.guildId)) {
    return { kind: 'answer', ...answer(appealReplies.serverGone) };
  }
  if (submitting.has(id.interactionId)) {
    return { kind: 'answer', ...answer(appealReplies.posting) };
  }
  return problem.appeal ? { kind: 'check' } : { kind: 'form' };
}

/**
 * Saves the sent card on its appeal, the saved appeal, or undefined when the card belongs to no
 * appeal. Staff may attach the same publication while Discord is still returning its send receipt,
 * and the ban's lift may close the appeal meanwhile: its card is still attached.
 */
function confirmAppealCard(db: Db, appeal: Appeal, messageId: string): Appeal | undefined {
  if (attachAppealCard(db, appeal, messageId)) return { ...appeal, messageId };
  const saved = getAppeal(db, appeal.guildId, appeal.caseId);
  if (
    !saved ||
    saved.channelId !== appeal.channelId ||
    saved.publishToken !== appeal.publishToken
  ) {
    return undefined;
  }
  if (saved.messageId === null && attachAppealCard(db, saved, messageId)) {
    return { ...saved, messageId };
  }
  return saved.messageId === messageId ? saved : undefined;
}

/**
 * A card that reached staff: sent, or (the ban was lifted meanwhile) shown closed, with why.
 * `shownReason` is the corrected ban reason the card was posted with, undefined when it had none or
 * that is unknown. `/edit-case` can't refresh a card that is not attached yet, so an edit made
 * meanwhile is shown now.
 */
function confirmed(db: Db, guild: Guild, saved: Appeal, shownReason?: string): Reply {
  const lifted = isLiftedAppeal(saved);
  if (lifted || correctedReason(db, saved) !== shownReason) {
    void track(refreshAppealCard(db, guild, saved));
  }
  if (!lifted) return appealReplies.sent;
  return { why: appealStatusText(saved, appealUnban(db, saved)), closed: saved };
}

function correctedReason(db: Db, { guildId, caseId }: AppealBanId | Appeal): string | undefined {
  return correctedReasons(db, guildId, [caseId]).get(caseId);
}

async function deliverAppeal(
  guild: Guild,
  db: Db,
  id: AppealBanId,
  user: AppealUser,
  raw: string,
  appeal?: Appeal,
): Promise<Reply> {
  const { guildId, caseId } = id;
  const text = appeal?.text ?? plainText(raw, appealLimits.textMax);
  if (Array.from(text).length < appealLimits.textMin) return appealReplies.tooShort;

  if (appeal) {
    const card = await findAppealCard(guild, appeal);
    if (card === 'legacy') return appealReplies.recoveryLegacy;
    if (card === 'unknown') return appealReplies.recoveryUnavailable;
    if (card === 'incomplete') return appealReplies.recoveryIncomplete;
    if (card !== 'missing') {
      const current = appealProblem(db, id, user.id, Date.now());
      if ('why' in current) return current;
      if (appeal.messageId !== null) return appealReplies.already;
      const saved = confirmAppealCard(db, appeal, card.messageId);
      return saved ? confirmed(db, guild, saved) : appealReplies.posting;
    }
  }

  const channelId = appealsChannelId(db, guildId);
  if (!channelId) return appealReplies.off;
  const failed = appeal ? appealReplies.repostFailed : appealReplies.postFailed;
  const [channel, permissions, state] = await Promise.all([
    fetchCardChannel(guild, channelId),
    freshCardPermissions(guild),
    banState(guild, user.id),
  ]);
  // The modal and REST checks may span a settings change, data cleanup or a later unban.
  const current = appealProblem(db, id, user.id, Date.now());
  if ('why' in current) return current;
  if (state === 'unknown') {
    // Without Ban Members no appeal can ever be checked: staff must fix it, not the user.
    if (permissions && !permissions.me.permissions.has(PermissionFlagsBits.BanMembers)) {
      alertAppealsBlocked(
        guildId,
        'ban',
        "I can't check a banned user's ban without **Ban Members**, so no appeal can be sent. Give it back to my role.",
      );
    }
    return appealReplies.banUnknown;
  }
  if (!state.banned) return appealReplies.notBanned;
  if (!matchesAppealedBan(current.entry, state.reason)) return appealReplies.banReplaced;
  if (appealsChannelId(db, guildId) !== channelId) return failed;
  if (channel === 'missing') {
    alertAppealsBlocked(
      guildId,
      'channel',
      `The appeals channel <#${channelId}> no longer exists. Pick another with \`/settings appeals set\`.`,
    );
    return failed;
  }
  if (channel === 'unknown' || !permissions) return failed;
  const problem = appealsChannelProblem(channel, permissions.me, permissions.everyone);
  if (problem) {
    alertAppealsBlocked(guildId, 'channel', problem);
    return failed;
  }

  const now = Date.now();
  const pending = appeal
    ? retryAppealCard(db, appeal, channelId, now)
    : claimAppeal(db, { guildId, caseId, userId: user.id, channelId, text, now });
  if (!pending?.publishToken) return appealReplies.posting;
  // The bot has no Mention Everyone: a ping role that stopped being mentionable (or was deleted)
  // is left out, and the card is posted without a ping.
  const roleId = appealsPingRoleId(db, guildId);
  const pingRoleId = roleId && guild.roles.cache.get(roleId)?.mentionable ? roleId : undefined;
  const shownReason = correctedReason(db, id);
  let messageId: string;
  try {
    const sent = await channel.send({
      ...cardReply(
        appealCard(pending, current.entry, {
          username: user.username,
          correctedReason: shownReason,
          pingRoleId,
        }),
      ),
      // Only the ping role staff chose may be mentioned.
      allowedMentions: pingRoleId ? { parse: [], roles: [pingRoleId] } : { parse: [] },
      nonce: pending.publishToken,
      enforceNonce: true,
    });
    messageId = sent.id;
  } catch (error) {
    // Discord errors can carry the appeal text; log IDs only.
    container.logger.warn(`Could not post the appeal of case ${caseId} in ${guildId}`);
    if (classifyDiscordError(error) !== 'refused') return appealReplies.postUncertain;
    refuseAppealCard(db, pending, !appeal);
    alertAppealsBlocked(
      guildId,
      'channel',
      `Discord refused my post in <#${channelId}>. Check that I have View Channel, Send Messages and Read Message History there.`,
    );
    return failed;
  }
  const saved = confirmAppealCard(db, pending, messageId);
  return saved ? confirmed(db, guild, saved, shownReason) : appealReplies.postUncertain;
}

/**
 * Posts a new appeal (`raw`, the form's text) or checks on the user's open one (`raw` undefined:
 * the Appeal button again), recovering its card when it went missing. The exact ban and card are
 * checked again before any post, and uncertain sends stay recoverable.
 */
export async function submitAppeal(
  client: Client,
  db: Db,
  id: AppealBanId,
  user: AppealUser,
  raw: string | undefined,
): Promise<AppealAnswer> {
  const guild = client.guilds.cache.get(id.guildId);
  if (!guild) return answer(appealReplies.serverGone);
  const initial = appealProblem(db, id, user.id, Date.now());
  if ('why' in initial) return answer(initial);
  // A check never starts an appeal: the appeal it was for is gone.
  if (raw === undefined && !initial.appeal) return answer(appealReplies.noAppeal);
  if (submitting.has(id.interactionId)) return answer(appealReplies.posting);
  submitting.add(id.interactionId);
  try {
    const reply = await deliverAppeal(guild, db, id, user, raw ?? '', initial.appeal);
    if (reply === appealReplies.sent) clearAppealsBlocked(id.guildId);
    return answer(reply);
  } catch {
    container.logger.error(`Could not save appeal delivery for case ${id.caseId} in ${id.guildId}`);
    return answer(appealReplies.deliveryUnknown);
  } finally {
    submitting.delete(id.interactionId);
  }
}
