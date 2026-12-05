import { container } from '@sapphire/framework';
import type { Client, Guild } from 'discord.js';
import type { Db } from '../../db/index.js';
import { classifyDiscordError } from '../moderation/discord-errors.js';
import { banState } from '../moderation/member-write.js';
import { plainText } from '../moderation/staff-text.js';
import { cardReply } from '../ui/index.js';
import { fetchCardChannel, findAppealCard, freshCardPermissions } from './card-history.js';
import { appealCard } from './cards.js';
import {
  appealProblem,
  appealReplies,
  appealsChannelProblem,
  matchesAppealedBan,
} from './checks.js';
import { appealLimits } from './config.js';
import type { AppealBanId } from './custom-ids.js';
import {
  type Appeal,
  appealsChannelId,
  attachAppealCard,
  claimAppeal,
  getAppeal,
  refuseAppealCard,
  retryAppealCard,
} from './store.js';

// Don't take over a claim while this process is still waiting for its Discord send to finish.
const submitting = new Set<string>();

/** Cache and database only: the modal must be the first response to the button. */
export function appealOpenProblem(
  client: Client,
  db: Db,
  id: AppealBanId,
  userId: string,
  now = Date.now(),
): string | undefined {
  if (!client.guilds.cache.has(id.guildId)) return appealReplies.serverGone;
  const problem = appealProblem(db, id, userId, now);
  if ('why' in problem) return problem.why;
  return submitting.has(id.interactionId) ? appealReplies.posting : undefined;
}

/** Staff may attach the same publication while Discord is still returning its send receipt. */
function confirmAppealCard(db: Db, appeal: Appeal, messageId: string): boolean {
  if (attachAppealCard(db, appeal, messageId)) return true;
  const saved = getAppeal(db, appeal.guildId, appeal.caseId);
  return (
    saved?.messageId === messageId &&
    saved.channelId === appeal.channelId &&
    saved.publishToken === appeal.publishToken
  );
}

async function deliverAppeal(
  guild: Guild,
  db: Db,
  id: AppealBanId,
  userId: string,
  raw: string,
  appeal?: Appeal,
) {
  const { guildId, caseId } = id;
  const text = appeal?.text ?? plainText(raw, appealLimits.textMax);
  if (Array.from(text).length < appealLimits.textMin) return appealReplies.tooShort;

  if (appeal) {
    const card = await findAppealCard(guild, appeal);
    if (card === 'legacy') return appealReplies.recoveryLegacy;
    if (card === 'unknown') return appealReplies.recoveryUnavailable;
    if (card === 'incomplete') return appealReplies.recoveryIncomplete;
    if (card !== 'missing') {
      const current = appealProblem(db, id, userId, Date.now());
      if ('why' in current) return current.why;
      if (appeal.messageId !== null) return appealReplies.already;
      return confirmAppealCard(db, appeal, card.messageId)
        ? appealReplies.sent
        : appealReplies.posting;
    }
  }

  const channelId = appealsChannelId(db, guildId);
  if (!channelId) return appealReplies.off;
  const failed = appeal ? appealReplies.repostFailed : appealReplies.postFailed;
  const [channel, permissions, state] = await Promise.all([
    fetchCardChannel(guild, channelId),
    freshCardPermissions(guild),
    banState(guild, userId),
  ]);
  // The modal and REST checks may span a settings change, data cleanup or a later unban.
  const current = appealProblem(db, id, userId, Date.now());
  if ('why' in current) return current.why;
  if (state === 'unknown') return appealReplies.banUnknown;
  if (!state.banned) return appealReplies.notBanned;
  if (!matchesAppealedBan(current.entry, state.reason)) return appealReplies.banReplaced;
  if (
    appealsChannelId(db, guildId) !== channelId ||
    typeof channel === 'string' ||
    !permissions ||
    appealsChannelProblem(channel, permissions.me, permissions.everyone)
  )
    return failed;

  const now = Date.now();
  const pending = appeal
    ? retryAppealCard(db, appeal, channelId, now)
    : claimAppeal(db, { guildId, caseId, userId, channelId, text, now });
  if (!pending?.publishToken) return appealReplies.posting;
  let messageId: string;
  try {
    const sent = await channel.send({
      ...cardReply(appealCard(pending, current.entry)),
      allowedMentions: { parse: [] },
      nonce: pending.publishToken,
      enforceNonce: true,
    });
    messageId = sent.id;
  } catch (error) {
    // Discord errors can carry the appeal text; log IDs only.
    container.logger.warn(`Could not post the appeal of case ${caseId} in ${guildId}`);
    if (classifyDiscordError(error) !== 'refused') return appealReplies.postUncertain;
    refuseAppealCard(db, pending, !appeal);
    return failed;
  }
  return confirmAppealCard(db, pending, messageId)
    ? appealReplies.sent
    : appealReplies.postUncertain;
}

/** Check the exact ban and card again before any post, and keep uncertain sends recoverable. */
export async function submitAppeal(
  client: Client,
  db: Db,
  id: AppealBanId,
  userId: string,
  raw: string,
): Promise<string> {
  const guild = client.guilds.cache.get(id.guildId);
  if (!guild) return appealReplies.serverGone;
  const initial = appealProblem(db, id, userId, Date.now());
  if ('why' in initial) return initial.why;
  if (submitting.has(id.interactionId)) return appealReplies.posting;
  submitting.add(id.interactionId);
  try {
    return await deliverAppeal(guild, db, id, userId, raw, initial.appeal);
  } catch {
    container.logger.error(`Could not save appeal delivery for case ${id.caseId} in ${id.guildId}`);
    return appealReplies.deliveryUnknown;
  } finally {
    submitting.delete(id.interactionId);
  }
}
