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
  Routes,
} from 'discord.js';
import type { Db } from '../../db/index.js';
import { isQuarantined, quarantinedStaffText } from '../antinuke/store.js';
import { logMod } from '../logs/send.js';
import { getCase } from '../moderation/cases.js';
import type { Mutation } from '../moderation/member-actions.js';
import { authorizeModerator, moderatorProblem } from '../moderation/member-authority.js';
import { lockMember, unlockMember } from '../moderation/member-locks.js';
import {
  banState,
  type CheckedWrite,
  checkMemberWrite,
  writeCheckedMember,
} from '../moderation/member-write.js';
import { withModerationDispatch } from '../moderation/rest.js';
import { plainText } from '../moderation/staff-text.js';
import { accents, card, cardReply } from '../ui/index.js';
import { refreshAppealCard } from './card-history.js';
import { appealLiftedText, appealUnbanText, decisionDm, denyModal } from './cards.js';
import { appealUnban, matchesAppealedBan } from './checks.js';
import { appealLimits } from './config.js';
import type { AppealId } from './custom-ids.js';
import {
  type Appeal,
  attachAppealCard,
  banLiftedSince,
  decideAppeal,
  getAppeal,
  liftingUnbanId,
  markAppealLifted,
  noteAppealOutcome,
} from './store.js';

export const decisionReplies = {
  noPermission: 'You need **Ban Members** in this server to decide appeals.',
  gone: "That appeal doesn't exist anymore.",
  decided: (appeal: Appeal) =>
    appeal.decidedBy === null
      ? `That appeal is closed: ${appealLiftedText(appeal)}`
      : `That appeal was already ${appeal.status} by <@${appeal.decidedBy}>.`,
  liftedNotDenied: (appeal: Appeal) =>
    `Nothing to deny: ${appealLiftedText(appeal)} The appeal is closed, and the user wasn't told.`,
  busy: 'Another moderation action for this user is still running. Try again in a moment.',
  banUnknown: "I couldn't check whether they are still banned. Nothing was changed.",
  banReplaced:
    "This doesn't match the original ban. Check Discord's ban list; nothing was changed.",
};

/** The interaction ID of an accepted appeal's unban: one per appeal, so it is never sent twice. */
export const appealInteractionId = (banCaseId: number) => `appeal:${banCaseId}`;

/** A private answer to staff that leaves the shared card alone. */
async function tellStaff(interaction: ButtonInteraction | ModalSubmitInteraction, text: string) {
  const payload = {
    ...cardReply(card(accents.brand, text), { ephemeral: true }),
    allowedMentions: { parse: [] },
  };
  try {
    if (interaction.deferred || interaction.replied) {
      await interaction.followUp(payload);
    } else {
      await interaction.reply(payload);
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

/** A stale card is a read of the recorded decision, never a replay of its side effects. */
async function reportDecision(
  db: Db,
  guild: Guild,
  appeal: Appeal,
  reply: (text: string) => Promise<void>,
) {
  const current = getAppeal(db, appeal.guildId, appeal.caseId);
  if (!current || current.messageId !== appeal.messageId || current.status === 'open') {
    return reply(decisionReplies.gone);
  }
  const outcome = appealUnbanText(current, appealUnban(db, current));
  await reply(`${decisionReplies.decided(current)}${outcome ? ` ${outcome}` : ''}`);
  await refreshAppealCard(db, guild, current);
}

/** Tells the user, saves whether that worked and updates the card. */
async function finish(client: Client, db: Db, guild: Guild, decided: Appeal) {
  const notified = await tellUser(client, decided.userId, decisionDm(guild.name, decided));
  const saved =
    noteAppealOutcome(db, decided.guildId, decided.caseId, { userNotified: notified }) ?? decided;
  await refreshAppealCard(db, guild, saved);
  return notified;
}

const told = (notified: boolean) =>
  notified ? ' They were told by DM.' : " I couldn't DM them the decision.";

/** Old or orphaned cards cannot decide a different appeal with the same case number. */
function staffCard(db: Db, interaction: ButtonInteraction | ModalSubmitInteraction, id: AppealId) {
  const appeal = getAppeal(db, id.guildId, id.caseId);
  const message = interaction.message;
  if (
    !appeal ||
    !message ||
    interaction.guildId !== appeal.guildId ||
    appeal.channelId !== interaction.channelId
  ) {
    return decisionReplies.gone;
  }
  const token = 'publishToken' in id ? id.publishToken : undefined;
  if (token !== undefined && token !== appeal.publishToken) return decisionReplies.gone;
  if (appeal.messageId === null) {
    // Discord delivered the card, but the send did not return or its receipt was not saved. The
    // appeal may since have been closed by its ban's lift: the card is still bound, so the press
    // reports that and refreshes it.
    if (
      (id.kind !== 'accept' && id.kind !== 'deny') ||
      !token ||
      message.author.id !== interaction.client.user.id ||
      !attachAppealCard(db, appeal, message.id)
    )
      return decisionReplies.gone;
    return { ...appeal, messageId: message.id };
  }
  return appeal.messageId === message.id ? appeal : decisionReplies.gone;
}

/** Fresh staff checks: Ban Members on a fetched member, not timed out, not quarantined. */
async function authorize(db: Db, guild: Guild, userId: string): Promise<GuildMember | string> {
  const actor = await authorizeModerator(guild, userId, 'unban');
  if (typeof actor === 'string') return actor;
  if (isQuarantined(db, guild.id, actor.id)) return quarantinedStaffText(db, guild.id);
  return actor;
}

/** Accepts a confirmed earlier lift without requiring the bot to take another action. */
async function acceptLifted(
  interaction: ButtonInteraction,
  db: Db,
  guild: Guild,
  appeal: Appeal,
  actorId: string,
) {
  const { caseId, userId } = appeal;
  const decided = decideAppeal(db, guild.id, caseId, {
    status: 'accepted',
    actorId,
    now: Date.now(),
  });
  if (!decided) return reportDecision(db, guild, appeal, (text) => tellStaff(interaction, text));
  const notified = await finish(interaction.client, db, guild, decided);
  void logMod(guild.id, {
    type: 'appeal_decided',
    decision: 'accepted',
    userId,
    actorId,
    banCaseId: caseId,
    notified,
  });
  return tellStaff(
    interaction,
    `Accepted. The ban was already lifted, so nothing was undone.${told(notified)}`,
  );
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
  const appeal = staffCard(db, interaction, id);
  if (typeof appeal === 'string') return tellStaff(interaction, appeal);
  if (appeal.status !== 'open') {
    return reportDecision(db, guild, appeal, (text) => tellStaff(interaction, text));
  }
  const { userId } = appeal;
  if (!lockMember(guild.id, userId)) return tellStaff(interaction, decisionReplies.busy);
  try {
    const ban = getCase(db, guild.id, appeal.caseId);
    if (ban?.action !== 'ban' || ban.importChannelId !== null || ban.targetId !== userId) {
      return tellStaff(interaction, decisionReplies.gone);
    }
    if (banLiftedSince(db, guild.id, userId, appeal.caseId)) {
      return await acceptLifted(interaction, db, guild, appeal, actor.id);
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
    // A confirmed lift needs no write checks, even if the banned user has rejoined.
    let state = await banState(guild, userId);
    const checked =
      state !== 'unknown' && state.banned && matchesAppealedBan(ban, state.reason)
        ? await checkMemberWrite(context, request)
        : undefined;
    // The ban can change during the write checks. Refresh staff authority after the last ban read.
    if (checked !== undefined) state = await banState(guild, userId);
    const freshActor = await authorize(db, guild, actor.id);
    if (typeof freshActor === 'string') return tellStaff(interaction, freshActor);
    const current = staffCard(db, interaction, id);
    if (typeof current === 'string') return tellStaff(interaction, current);
    if (current.status !== 'open') {
      return await reportDecision(db, guild, current, (text) => tellStaff(interaction, text));
    }
    if (
      (state !== 'unknown' && !state.banned) ||
      banLiftedSince(db, guild.id, userId, appeal.caseId)
    ) {
      return await acceptLifted(interaction, db, guild, current, freshActor.id);
    }
    if (state === 'unknown') return tellStaff(interaction, decisionReplies.banUnknown);

    if (!matchesAppealedBan(ban, state.reason)) {
      return tellStaff(interaction, decisionReplies.banReplaced);
    }
    if (typeof checked === 'string') return tellStaff(interaction, checked);
    if (!checked || 'banned' in checked || !checked.write) {
      return tellStaff(interaction, decisionReplies.banUnknown);
    }
    const write = checked.write;
    const route = Routes.guildBan(guild.id, userId);
    const guarded: CheckedWrite = {
      ...checked,
      write: (entry) =>
        withModerationDispatch(
          {
            retryRateLimit: false,
            // A queued request can outlive the checks. Stop on changes already seen by the bot;
            // Discord has no conditional unban that can rule out an unseen replacement.
            allow: (url, method) =>
              method === 'DELETE' &&
              url.endsWith(route) &&
              guild.available &&
              !moderatorProblem(guild.members.cache.get(freshActor.id), 'unban') &&
              !moderatorProblem(guild.members.cache.get(context.botId), 'unban') &&
              !isQuarantined(db, guild.id, freshActor.id) &&
              !guild.members.cache.has(userId) &&
              matchesAppealedBan(ban, guild.bans.cache.get(userId)?.reason ?? null) &&
              !banLiftedSince(db, guild.id, userId, appeal.caseId),
          },
          () => write(entry),
        ),
    };
    const result = await writeCheckedMember({ ...context, actor: freshActor }, request, guarded, {
      relatedCaseId: appeal.caseId,
      detail: { kind: 'appeal', banCaseId: appeal.caseId },
      onReserve(tx, entry) {
        if (
          !decideAppeal(tx, guild.id, appeal.caseId, {
            status: 'accepted',
            actorId: freshActor.id,
            now: Date.now(),
            unbanCaseId: entry.id,
          })
        )
          throw new Error('Appeal was already decided');
      },
    });
    if (result.kind === 'reply') return tellStaff(interaction, result.text);
    const withCase = getAppeal(db, guild.id, appeal.caseId);
    if (!withCase) return tellStaff(interaction, result.text);
    const applied = result.entry.status === 'applied';
    if (!applied) {
      // Refused or unconfirmed: the user is not told they are unbanned.
      await refreshAppealCard(db, guild, withCase);
      return tellStaff(interaction, `Accepted, but: ${result.text}`);
    }
    const notified = await finish(interaction.client, db, guild, withCase);
    return tellStaff(interaction, `${result.text}${told(notified)}`);
  } finally {
    unlockMember(guild.id, userId);
  }
}

/** Deny on an appeal card: quick checks, then the optional reason form (it must answer first). */
export async function denyAppealButton(
  interaction: ButtonInteraction,
  db: Db,
  id: AppealId,
): Promise<void> {
  if (!interaction.memberPermissions?.has(PermissionFlagsBits.BanMembers)) {
    return tellStaff(interaction, decisionReplies.noPermission);
  }
  if (isQuarantined(db, id.guildId, interaction.user.id)) {
    return tellStaff(interaction, quarantinedStaffText(db, id.guildId));
  }
  const appeal = staffCard(db, interaction, id);
  if (typeof appeal === 'string') return tellStaff(interaction, appeal);
  if (appeal.status !== 'open') {
    await interaction.deferUpdate();
    const guild = interaction.guild as Guild;
    const actor = await authorize(db, guild, interaction.user.id);
    if (typeof actor === 'string') return tellStaff(interaction, actor);
    return reportDecision(db, guild, appeal, (text) => tellStaff(interaction, text));
  }
  await interaction.showModal(denyModal(id.guildId, id.caseId));
}

/** How the appeal's ban was lifted, if it was: an applied unban case, or Discord's ban list. */
async function liftedBan(
  db: Db,
  guild: Guild,
  appeal: Appeal,
): Promise<{ unbanCaseId?: number } | undefined> {
  const unbanCaseId = liftingUnbanId(db, guild.id, appeal.userId, appeal.caseId);
  if (unbanCaseId !== undefined) return { unbanCaseId };
  const state = await banState(guild, appeal.userId);
  return state !== 'unknown' && !state.banned ? {} : undefined;
}

/**
 * The Deny form: checked again for the presser, then the denial is claimed (the first of Accept and
 * Deny wins) with its optional reason, the user is told and the card updated. One mod log line.
 * A ban already lifted is not denied (the user would read that they are still banned): its appeal
 * is closed like any lifted ban's, and nobody is told.
 */
export async function denyAppeal(
  interaction: ModalSubmitInteraction,
  db: Db,
  id: AppealId,
  rawReason: string,
): Promise<void> {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const reply = (text: string) =>
    interaction
      .editReply({
        ...cardReply(card(accents.brand, text), { ephemeral: true }),
        allowedMentions: { parse: [] },
      })
      .then(() => undefined);
  const guild = interaction.guild as Guild;
  const actor = await authorize(db, guild, interaction.user.id);
  if (typeof actor === 'string') return reply(actor);
  const pressed = staffCard(db, interaction, id);
  if (typeof pressed === 'string') return reply(pressed);
  if (pressed.status !== 'open') return reportDecision(db, guild, pressed, reply);
  const lifted = await liftedBan(db, guild, pressed);
  // The card may have been decided or replaced during the ban lookup.
  const current = staffCard(db, interaction, id);
  if (typeof current === 'string') return reply(current);
  if (current.status !== 'open') return reportDecision(db, guild, current, reply);
  if (lifted) {
    const closed = markAppealLifted(db, guild.id, current.caseId, { ...lifted, now: Date.now() });
    if (!closed) return reportDecision(db, guild, current, reply);
    await refreshAppealCard(db, guild, closed);
    return reply(decisionReplies.liftedNotDenied(closed));
  }
  const reason = plainText(rawReason, appealLimits.denyReasonMax);
  const decided = decideAppeal(db, guild.id, id.caseId, {
    status: 'denied',
    actorId: actor.id,
    ...(reason ? { reason } : {}),
    now: Date.now(),
  });
  if (!decided) return reportDecision(db, guild, current, reply);
  const notified = await finish(interaction.client, db, guild, decided);
  void logMod(guild.id, {
    type: 'appeal_decided',
    decision: 'denied',
    userId: decided.userId,
    actorId: actor.id,
    banCaseId: decided.caseId,
    notified,
    ...(reason ? { reason } : {}),
  });
  return reply(`Denied the appeal of case #${decided.caseId}.${told(notified)}`);
}
