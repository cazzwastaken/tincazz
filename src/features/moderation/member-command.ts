import { container } from '@sapphire/framework';
import {
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  MessageFlags,
  type UserContextMenuCommandInteraction,
} from 'discord.js';
import type { Db } from '../../db/index.js';
import { isQuarantined, quarantinedStaffText } from '../antinuke/store.js';
import { addBotText } from '../install/index.js';
import {
  noCase,
  type PrivateCaseView,
  previousReceipt,
  showCase,
  showHistory,
} from './case-views.js';
import { caseByInteraction, getCase } from './cases.js';
import type { HistoryButtonId } from './custom-ids.js';
import { escalateWarning } from './escalation.js';
import { canReadDynoSource } from './import-source.js';
import { authorizeModerator, type MemberAction } from './member-authority.js';
import { lockMember, unlockMember } from './member-locks.js';
import { dmSent, sendNotice, unconfirmedDm, unusedReasonDm } from './member-notify.js';
import { parseMutation, selectTarget } from './member-parse.js';
import { runMemberWrite, type WriteResult } from './member-write.js';

/** `/mod`: member actions and private case views. */
export async function memberModerationCommand(interaction: ChatInputCommandInteraction, db: Db) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const reply = async (body: string | PrivateCaseView) => {
    const payload = typeof body === 'string' ? { content: body } : body;
    try {
      return await interaction.editReply({ ...payload, allowedMentions: { parse: [] } });
    } catch {
      // Sapphire logs command errors. The original Discord error can carry private reply text.
      throw new Error(`Could not send private moderation reply for interaction ${interaction.id}`);
    }
  };
  const { guild, options } = interaction;
  if (!guild) return reply(addBotText);

  const action = options.getSubcommand() as MemberAction;
  const actor = await authorizeModerator(guild, interaction.user.id, action);
  if (typeof actor === 'string') return reply(actor);
  // Viewing cases stays open; acting waits for the owner's `/antinuke restore`.
  if (action !== 'case' && action !== 'history' && isQuarantined(db, guild.id, actor.id)) {
    return reply(quarantinedStaffText);
  }
  if (action === 'case') {
    const entry = getCase(db, guild.id, options.getInteger('id', true));
    if (!entry) return reply(noCase);
    if (entry.importChannelId !== null) {
      if (!(await canReadDynoSource(guild, actor, entry.importChannelId))) return reply(noCase);
      return reply({ content: showCase(db, entry), flags: MessageFlags.SuppressEmbeds });
    }
    return reply(showCase(db, entry));
  }
  if (action === 'history') {
    const target = selectTarget(options, action);
    if (typeof target === 'string') return reply(target);
    return reply(
      await showHistory(
        db,
        guild,
        actor,
        target.id,
        options.getBoolean('active-warnings') === true,
      ),
    );
  }

  const previous = caseByInteraction(db, guild.id, interaction.id);
  if (previous) return reply(previousReceipt(previous));
  const request = parseMutation(db, guild.id, options, action);
  if (typeof request === 'string') return reply(request);

  // Shared with the timed ban timer, so an expiry and a staff action never overlap.
  if (!lockMember(guild.id, request.targetId)) {
    return reply('Another moderation action for this user is still running.');
  }
  let result: WriteResult;
  try {
    const context = {
      db,
      guild,
      actor,
      interactionId: interaction.id,
      botId: interaction.client.user.id,
    };
    result = await runMemberWrite(context, request);
    // Still under the guard, so a second warning can't count the same warnings.
    if (request.action === 'warn' && result.kind === 'recorded') {
      const warned = result;
      try {
        result = await escalateWarning(context, request, warned);
      } catch {
        // The warning is recorded either way, so its reply and DM still go out. A database error
        // can carry the reason as a SQL parameter: log IDs only.
        container.logger.error(
          `Could not apply the escalation rule to warning case #${warned.entry.id} in ${guild.id}`,
        );
        result = { ...warned, text: `${warned.text} I couldn't apply the escalation rule.` };
      }
    }
  } finally {
    unlockMember(guild.id, request.targetId);
  }
  if (result.kind === 'reply') return reply(result.text);
  if (!result.notice) {
    // A warning with no notice may still have used the reason option in a combined ban DM.
    const unused =
      request.action === 'warn' &&
      !request.dm &&
      !result.notifiedEarly &&
      request.includeReason !== undefined;
    return reply(`${result.text}${unused ? unusedReasonDm : ''}`);
  }

  // Notify only after success is durable and outside the mutation guard.
  const { recipient, message } = result.notice;
  const sent = await sendNotice(recipient, message);
  return reply(`${result.text}${sent ? dmSent : unconfirmedDm}`);
}

/** The "Mod history" user menu: the same private history as `/mod history`, for the same staff. */
export async function historyMenu(interaction: UserContextMenuCommandInteraction, db: Db) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const reply = async (body: PrivateCaseView) => {
    try {
      return await interaction.editReply({ ...body, allowedMentions: { parse: [] } });
    } catch {
      // The original Discord error can carry the private history text.
      throw new Error(`Could not send moderation history for interaction ${interaction.id}`);
    }
  };
  const { guild } = interaction;
  if (!guild) return reply({ content: addBotText, components: [] });
  const actor = await authorizeModerator(guild, interaction.user.id, 'history');
  if (typeof actor === 'string') return reply({ content: actor, components: [] });
  return reply(await showHistory(db, guild, actor, interaction.targetUser.id, false));
}

/**
 * Older or Newer on a history page. The ID holds the whole request, so it works after a restart;
 * the presser's staff permissions are checked again on every press.
 */
export async function historyButton(interaction: ButtonInteraction, db: Db, id: HistoryButtonId) {
  await interaction.deferUpdate();
  const show = async (body: PrivateCaseView) => {
    try {
      return await interaction.editReply({ ...body, allowedMentions: { parse: [] } });
    } catch {
      // The original Discord error can carry the private history text.
      throw new Error(`Could not update moderation history for interaction ${interaction.id}`);
    }
  };
  const { guild } = interaction;
  if (!guild) return show({ content: addBotText, components: [] });
  const actor = await authorizeModerator(guild, interaction.user.id, 'history');
  if (typeof actor === 'string') return show({ content: actor, components: [] });
  const cursor = { direction: id.direction, id: id.cursor };
  return show(await showHistory(db, guild, actor, id.targetId, id.activeWarnings, cursor));
}
