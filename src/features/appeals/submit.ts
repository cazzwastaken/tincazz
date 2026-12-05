import { container } from '@sapphire/framework';
import type { Client, GuildMember } from 'discord.js';
import type { Db } from '../../db/index.js';
import { banState } from '../moderation/member-write.js';
import { cardReply } from '../ui/index.js';
import { appealCard } from './cards.js';
import {
  type AppealsChannelLike,
  appealProblem,
  appealReplies,
  appealsChannelProblem,
  matchesAppealedBan,
  plainText,
} from './checks.js';
import { appealLimits } from './config.js';
import type { AppealId } from './custom-ids.js';
import { appealsChannelId, attachAppealCard, claimAppeal, dropAppealClaim } from './store.js';

type PostableChannel = AppealsChannelLike & {
  send(options: unknown): Promise<{ id: string }>;
};

/**
 * What to tell a banned user who pressed Appeal, before the form opens: undefined to open it.
 * Database and cache only, since a form must be the first answer, within three seconds.
 */
export function appealOpenProblem(
  client: Client,
  db: Db,
  { guildId, caseId }: AppealId,
  userId: string,
  now = Date.now(),
): string | undefined {
  if (!client.guilds.cache.has(guildId)) return appealReplies.serverGone;
  const problem = appealProblem(db, guildId, caseId, userId, now);
  return 'why' in problem ? problem.why : undefined;
}

/**
 * A submitted appeal form: everything checked again (the user is still banned, now over REST),
 * the appeal claimed for its case, then posted to the appeals channel for staff. Nothing is kept
 * when the card can't be posted, so the user can try again. Returns the private reply.
 */
export async function submitAppeal(
  client: Client,
  db: Db,
  { guildId, caseId }: AppealId,
  userId: string,
  raw: string,
  now = Date.now(),
): Promise<string> {
  const text = plainText(raw, appealLimits.textMax);
  if (Array.from(text).length < appealLimits.textMin) return appealReplies.tooShort;
  const guild = client.guilds.cache.get(guildId);
  if (!guild) return appealReplies.serverGone;
  const problem = appealProblem(db, guildId, caseId, userId, now);
  if ('why' in problem) return problem.why;
  const state = await banState(guild, userId);
  if (state === 'unknown') return appealReplies.banUnknown;
  if (!state.banned) return appealReplies.notBanned;
  if (!matchesAppealedBan(problem.entry, state.reason)) return appealReplies.banReplaced;

  // Checked again at every post: a channel that became readable by everyone gets no appeals.
  const channelId = appealsChannelId(db, guildId);
  const channel = channelId
    ? (guild.channels.cache.get(channelId) as PostableChannel | undefined)
    : undefined;
  const me = guild.members.me as GuildMember | null;
  if (!channel || !me || appealsChannelProblem(channel, me, guild.roles.everyone)) {
    return appealReplies.postFailed;
  }

  const appeal = claimAppeal(
    db,
    { guildId, caseId, userId, text, now },
    appealLimits.abandonedClaimMs,
  );
  if (!appeal) return appealReplies.already;
  let messageId: string;
  try {
    const sent = await channel.send({
      ...cardReply(appealCard(appeal, problem.entry)),
      allowedMentions: { parse: [] },
    });
    messageId = sent.id;
  } catch {
    // Discord errors can carry the appeal text; log IDs only.
    container.logger.warn(`Could not post the appeal of case ${caseId} in ${guildId}`);
    dropAppealClaim(db, guildId, caseId);
    return appealReplies.postFailed;
  }
  attachAppealCard(db, guildId, caseId, channel.id, messageId);
  return appealReplies.sent;
}
