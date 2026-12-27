import { container } from '@sapphire/framework';
import {
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type Guild,
  MessageFlags,
  type UserContextMenuCommandInteraction,
} from 'discord.js';
import type { Db } from '../../db/index.js';
import { isQuarantined, quarantinedStaffText } from '../antinuke/store.js';
import { addBotText } from '../install/index.js';
import { accents } from '../ui/index.js';
import { editCase } from './case-edit-command.js';
import {
  caseNotice,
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
import type { ModerationOptions } from './options.js';

/** What a member action needs, whichever way staff asked for it. */
export interface MemberActionRequest {
  db: Db;
  guild: Guild;
  /** The staff member who asked for it. */
  actorId: string;
  /** The action to run. */
  action: MemberAction;
  /** The options of the action, read from the slash options or the prefix line. */
  options: ModerationOptions;
  /** The interaction or message ID: it keys the case, so a repeat never writes twice. */
  commandId: string;
  /** The bot's own user ID, read only when an action needs to write to Discord. */
  botId: () => string;
}

/**
 * Runs a member action and returns the answer for staff: plain text for a refusal or a receipt, a
 * card for a case or a history page.
 */
export async function runMemberAction(
  request: MemberActionRequest,
): Promise<string | PrivateCaseView> {
  const { db, guild, actorId, action, options, commandId, botId } = request;
  const actor = await authorizeModerator(guild, actorId, action);
  if (typeof actor === 'string') return actor;
  // Viewing cases stays open; acting waits for the owner's `/antinuke restore`.
  if (action !== 'case' && action !== 'history' && isQuarantined(db, guild.id, actor.id)) {
    return quarantinedStaffText(db, guild.id);
  }
  if (action === 'case') {
    const id = options.getInteger('id');
    if (id === null) return 'Give the number of the case to open.';
    const entry = getCase(db, guild.id, id);
    if (!entry) return noCase;
    if (entry.importChannelId !== null) {
      if (!(await canReadDynoSource(guild, actor, entry.importChannelId))) return noCase;
    }
    return showCase(db, entry);
  }
  if (action === 'history') {
    const target = selectTarget(options, action);
    if (typeof target === 'string') return target;
    return showHistory(db, guild, actor, target.id, options.getBoolean('active-warnings') === true);
  }
  if (action === 'edit-case') return editCase(request, actor);

  const previous = caseByInteraction(db, guild.id, commandId);
  if (previous) return previousReceipt(previous);
  const mutation = parseMutation(db, guild.id, options, action);
  if (typeof mutation === 'string') return mutation;

  // Shared with the timed ban timer, so an expiry and a staff action never overlap.
  if (!lockMember(guild.id, mutation.targetId)) {
    return 'Another moderation action for this user is still running.';
  }
  let result: WriteResult;
  try {
    const context = { db, guild, actor, interactionId: commandId, botId: botId() };
    result = await runMemberWrite(context, mutation);
    // Still under the guard, so a second warning can't count the same warnings.
    if (mutation.action === 'warn' && result.kind === 'recorded') {
      const warned = result;
      try {
        result = await escalateWarning(context, mutation, warned);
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
    unlockMember(guild.id, mutation.targetId);
  }
  if (result.kind === 'reply') return result.text;
  if (!result.notice) {
    // A warning with no notice may still have used the reason option in a combined ban DM.
    const unused =
      mutation.action === 'warn' &&
      !mutation.dm &&
      !result.notifiedEarly &&
      mutation.includeReason !== undefined;
    return `${result.text}${unused ? unusedReasonDm : ''}`;
  }

  // Notify only after success is durable and outside the mutation guard.
  const { recipient, message } = result.notice;
  const sent = await sendNotice(recipient, message);
  return `${result.text}${sent ? dmSent : unconfirmedDm}`;
}

/** A slash command's answer: private, so a reason never reaches the channel. */
async function editPrivate(
  interaction: ChatInputCommandInteraction,
  body: string | PrivateCaseView,
) {
  const payload = typeof body === 'string' ? { content: body } : body;
  try {
    return await interaction.editReply({ ...payload, allowedMentions: { parse: [] } });
  } catch {
    // Sapphire logs command errors. The original Discord error can carry private reply text.
    throw new Error(`Could not send private moderation reply for interaction ${interaction.id}`);
  }
}

/**
 * The member moderation commands: `/warn`, `/kick` and the rest, and their `?` forms. The action
 * is named by the command itself, so both ways ask for the same thing.
 */
export async function memberModerationCommand(
  interaction: ChatInputCommandInteraction,
  db: Db,
  action: MemberAction,
) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const { guild } = interaction;
  if (!guild) return editPrivate(interaction, addBotText);
  const body = await runMemberAction({
    db,
    guild,
    actorId: interaction.user.id,
    action,
    options: interaction.options,
    commandId: interaction.id,
    botId: () => interaction.client.user?.id ?? '',
  });
  return editPrivate(interaction, body);
}

/** The "Mod history" user menu: the same private history as `/history`, for the same staff. */
export async function historyMenu(interaction: UserContextMenuCommandInteraction, db: Db) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const show = async (body: PrivateCaseView) => {
    try {
      return await interaction.editReply({ ...body, allowedMentions: { parse: [] } });
    } catch {
      // The original Discord error can carry the private history text.
      throw new Error(`Could not send moderation history for interaction ${interaction.id}`);
    }
  };
  const { guild } = interaction;
  if (!guild) return show(caseNotice(addBotText));
  const actor = await authorizeModerator(guild, interaction.user.id, 'history');
  if (typeof actor === 'string') return show(caseNotice(actor, accents.error));
  return show(await showHistory(db, guild, actor, interaction.targetUser.id, false));
}

/**
 * Older or Newer on a history page. The ID holds the whole request, so it works after a restart;
 * the presser's staff permissions are checked again on every press.
 */
export async function historyButton(interaction: ButtonInteraction, db: Db, id: HistoryButtonId) {
  await interaction.deferUpdate();
  const show = async (body: PrivateCaseView) => {
    try {
      return await interaction.editReply({
        ...body,
        content: null,
        embeds: [],
        allowedMentions: { parse: [] },
      });
    } catch {
      // The original Discord error can carry the private history text.
      throw new Error(`Could not update moderation history for interaction ${interaction.id}`);
    }
  };
  const { guild } = interaction;
  if (!guild) return show(caseNotice(addBotText));
  const actor = await authorizeModerator(guild, interaction.user.id, 'history');
  if (typeof actor === 'string') return show(caseNotice(actor, accents.error));
  const cursor = { direction: id.direction, id: id.cursor };
  return show(await showHistory(db, guild, actor, id.targetId, id.activeWarnings, cursor));
}
