import { container } from '@sapphire/framework';
import {
  type ButtonInteraction,
  type Client,
  type Guild,
  type GuildMember,
  type MessageCreateOptions,
  MessageFlags,
  type ModalSubmitInteraction,
  PermissionFlagsBits,
} from 'discord.js';
import type { Db } from '../../db/index.js';
import { isQuarantined, quarantinedStaffText } from '../antinuke/store.js';
import { logMod } from '../logs/send.js';
import { getCase } from '../moderation/cases.js';
import type { Mutation } from '../moderation/member-actions.js';
import { authorizeModerator } from '../moderation/member-authority.js';
import { lockMember, unlockMember } from '../moderation/member-locks.js';
import { banState, checkMemberWrite, writeCheckedMember } from '../moderation/member-write.js';
import { cardReply } from '../ui/index.js';
import { appealCard, decisionDm, denyModal } from './cards.js';
import { plainText } from './checks.js';
import { appealLimits } from './config.js';
import type { AppealId } from './custom-ids.js';
import {
  type Appeal,
  banLiftedSince,
  decideAppeal,
  getAppeal,
  noteAppealOutcome,
} from './store.js';

export const decisionReplies = {
  noPermission: 'You need **Ban Members** in this server to decide appeals.',
  gone: "That appeal doesn't exist anymore.",
  decided: (appeal: Appeal) =>
    `That appeal was already ${appeal.status} by <@${appeal.decidedBy}>.`,
  busy: 'Another moderation action for this user is still running. Try again in a moment.',
  banUnknown: "I couldn't check whether they are still banned. Nothing was changed.",
};

/** The interaction ID of an accepted appeal's unban: one per appeal, so it is never sent twice. */
export const appealInteractionId = (banCaseId: number) => `appeal:${banCaseId}`;

/** A private answer to staff that leaves the shared card alone. */
async function tellStaff(interaction: ButtonInteraction | ModalSubmitInteraction, text: string) {
  const payload = { content: text, allowedMentions: { parse: [] } };
  try {
    if (interaction.deferred || interaction.replied) {
      await interaction.followUp({ ...payload, flags: MessageFlags.Ephemeral });
    } else {
      await interaction.reply({ ...payload, flags: MessageFlags.Ephemeral });
    }
  } catch {
    // The original Discord error can carry the reply text.
    container.logger.warn(`Could not answer appeal interaction ${interaction.id}`);
  }
}

/** DMs the user the decision, bounded like a ban DM. False when it could not be delivered. */
async function tellUser(
  client: Client,
  userId: string,
  message: MessageCreateOptions,
): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<false>((resolve) => {
    timer = setTimeout(resolve, appealLimits.dmTimeoutMs, false);
  });
  const send = Promise.resolve()
    .then(() => client.users.fetch(userId))
    .then((user) => user.send(message))
    .then(
      () => true,
      () => false,
    );
  try {
    return await Promise.race([send, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** Shows the decision on the appeal card, wherever it was posted. Best effort. */
async function refreshCard(client: Client, db: Db, appeal: Appeal) {
  if (!appeal.channelId || !appeal.messageId) return;
  const ban = getCase(db, appeal.guildId, appeal.caseId);
  if (!ban) return;
  const unban =
    appeal.unbanCaseId === null ? undefined : getCase(db, appeal.guildId, appeal.unbanCaseId);
  try {
    const channel = await client.channels.fetch(appeal.channelId);
    if (!channel?.isTextBased() || channel.isDMBased()) return;
    await channel.messages.edit(appeal.messageId, {
      ...cardReply(appealCard(appeal, ban, unban)),
      allowedMentions: { parse: [] },
    });
  } catch {
    container.logger.warn(`Could not update the appeal card of case ${appeal.caseId}`);
  }
}

/** Tells the user, saves whether that worked and updates the card. */
async function finish(client: Client, db: Db, guild: Guild, decided: Appeal) {
  const notified = await tellUser(client, decided.userId, decisionDm(guild.name, decided));
  const saved =
    noteAppealOutcome(db, decided.guildId, decided.caseId, { userNotified: notified }) ?? decided;
  await refreshCard(client, db, saved);
  return { saved, notified };
}

const told = (notified: boolean) =>
  notified ? ' They were told by DM.' : " I couldn't DM them the decision.";

/**
 * Staff-side checks that need no REST call, for the Deny button before its form: Ban Members as
 * Discord sent it with the press, not quarantined, and the appeal still open.
 */
function quickProblem(
  db: Db,
  interaction: ButtonInteraction | ModalSubmitInteraction,
  id: AppealId,
): string | undefined {
  if (!interaction.memberPermissions?.has(PermissionFlagsBits.BanMembers)) {
    return decisionReplies.noPermission;
  }
  if (isQuarantined(db, id.guildId, interaction.user.id)) return quarantinedStaffText;
  const appeal = getAppeal(db, id.guildId, id.caseId);
  if (!appeal) return decisionReplies.gone;
  if (appeal.status !== 'open') return decisionReplies.decided(appeal);
  return undefined;
}

/** Fresh staff checks: Ban Members on a fetched member, not timed out, not quarantined. */
async function authorize(db: Db, guild: Guild, userId: string): Promise<GuildMember | string> {
  const actor = await authorizeModerator(guild, userId, 'unban');
  if (typeof actor === 'string') return actor;
  if (isQuarantined(db, guild.id, actor.id)) return quarantinedStaffText;
  return actor;
}

/**
 * Accept on an appeal card: checked again for the presser, then the decision is claimed (the first
 * of Accept and Deny wins), then the user is unbanned through a normal case reserved under the
 * appeal's own interaction ID, so a repeated press never sends a second unban. A ban already
 * lifted (by hand, by its expiry, or by Discord) is accepted with nothing to undo.
 */
export async function acceptAppeal(
  interaction: ButtonInteraction,
  db: Db,
  id: AppealId,
): Promise<void> {
  await interaction.deferUpdate();
  const guild = interaction.guild as Guild;
  const actor = await authorize(db, guild, interaction.user.id);
  if (typeof actor === 'string') return tellStaff(interaction, actor);
  const appeal = getAppeal(db, guild.id, id.caseId);
  if (!appeal) return tellStaff(interaction, decisionReplies.gone);
  if (appeal.status !== 'open') return tellStaff(interaction, decisionReplies.decided(appeal));
  const { userId } = appeal;
  if (!lockMember(guild.id, userId)) return tellStaff(interaction, decisionReplies.busy);
  try {
    // A later unban means this case's ban is over: an old appeal must never lift a newer ban.
    const lifted = banLiftedSince(db, guild.id, userId, appeal.caseId);
    const state = lifted ? { banned: false as const } : await banState(guild, userId);
    if (state === 'unknown') return tellStaff(interaction, decisionReplies.banUnknown);
    const now = Date.now();
    if (!state.banned) {
      const decided = decideAppeal(db, guild.id, appeal.caseId, {
        status: 'accepted',
        actorId: actor.id,
        now,
      });
      if (!decided) return tellStaff(interaction, alreadyDecided(db, appeal));
      const { notified } = await finish(interaction.client, db, guild, decided);
      void logMod(guild.id, {
        type: 'appeal_decided',
        decision: 'accepted',
        userId,
        actorId: actor.id,
        banCaseId: appeal.caseId,
        notified,
      });
      return tellStaff(
        interaction,
        `Accepted. The ban was already lifted, so nothing was undone.${told(notified)}`,
      );
    }

    const request: Mutation = {
      action: 'unban',
      targetId: userId,
      reason: `Appeal of case #${appeal.caseId} accepted.`,
      dm: undefined,
      unusedIncludeReason: false,
      durationMs: 0,
      deleteHours: 0,
    };
    const context = {
      db,
      guild,
      actor,
      interactionId: appealInteractionId(appeal.caseId),
      botId: interaction.client.user.id,
    };
    // The bot's own checks come before the claim, so a refusal leaves the appeal open.
    const checked = await checkMemberWrite(context, request);
    if (typeof checked === 'string') return tellStaff(interaction, checked);
    if ('banned' in checked) return tellStaff(interaction, decisionReplies.banUnknown);
    const decided = decideAppeal(db, guild.id, appeal.caseId, {
      status: 'accepted',
      actorId: actor.id,
      now,
    });
    if (!decided) return tellStaff(interaction, alreadyDecided(db, appeal));
    const result = await writeCheckedMember(context, request, checked, {
      relatedCaseId: appeal.caseId,
      detail: { kind: 'appeal', banCaseId: appeal.caseId },
    });
    const unbanCaseId = result.kind === 'recorded' ? result.entry.id : undefined;
    const withCase =
      (unbanCaseId === undefined
        ? decided
        : noteAppealOutcome(db, guild.id, appeal.caseId, { unbanCaseId })) ?? decided;
    const applied = result.kind === 'recorded' && result.entry.status === 'applied';
    if (!applied) {
      // Refused or unconfirmed: the user is not told they are unbanned.
      await refreshCard(interaction.client, db, withCase);
      return tellStaff(interaction, `Accepted, but: ${result.text}`);
    }
    const { notified } = await finish(interaction.client, db, guild, withCase);
    return tellStaff(interaction, `${result.text}${told(notified)}`);
  } finally {
    unlockMember(guild.id, userId);
  }
}

function alreadyDecided(db: Db, appeal: Appeal): string {
  const now = getAppeal(db, appeal.guildId, appeal.caseId);
  return now ? decisionReplies.decided(now) : decisionReplies.gone;
}

/** Deny on an appeal card: quick checks, then the optional reason form (it must answer first). */
export async function denyAppealButton(
  interaction: ButtonInteraction,
  db: Db,
  id: AppealId,
): Promise<void> {
  const problem = quickProblem(db, interaction, id);
  if (problem) return tellStaff(interaction, problem);
  await interaction.showModal(denyModal(id.guildId, id.caseId));
}

/**
 * The Deny form: checked again for the presser, then the denial is claimed (the first of Accept and
 * Deny wins) with its optional reason, the user is told and the card updated. One mod log line.
 */
export async function denyAppeal(
  interaction: ModalSubmitInteraction,
  db: Db,
  id: AppealId,
  rawReason: string,
): Promise<void> {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const reply = (text: string) =>
    interaction.editReply({ content: text, allowedMentions: { parse: [] } }).then(() => undefined);
  const guild = interaction.guild as Guild;
  const actor = await authorize(db, guild, interaction.user.id);
  if (typeof actor === 'string') return reply(actor);
  const reason = plainText(rawReason, appealLimits.denyReasonMax);
  const decided = decideAppeal(db, guild.id, id.caseId, {
    status: 'denied',
    actorId: actor.id,
    ...(reason ? { reason } : {}),
    now: Date.now(),
  });
  if (!decided) {
    const appeal = getAppeal(db, guild.id, id.caseId);
    return reply(appeal ? decisionReplies.decided(appeal) : decisionReplies.gone);
  }
  const { notified } = await finish(interaction.client, db, guild, decided);
  void logMod(guild.id, {
    type: 'appeal_decided',
    decision: 'denied',
    userId: decided.userId,
    actorId: actor.id,
    banCaseId: decided.caseId,
    notified,
  });
  return reply(`Denied the appeal of case #${decided.caseId}.${told(notified)}`);
}
