import type { ChatInputCommandInteraction } from 'discord.js';
import type { Db } from '../../db/index.js';
import { appealsChannelId } from '../appeals/store.js';
import { moderationDurationHints, parseModerationDuration } from '../duration/index.js';
import { moderationDmDefaults } from '../settings/store.js';
import { getCase } from './cases.js';
import { type Mutation, memberActions } from './member-actions.js';
import type { MemberAction, MemberWriteAction } from './member-authority.js';
import { memberLimits, parseModerationUserId } from './member-inputs.js';

export type Options = ChatInputCommandInteraction['options'];

export function selectTarget(
  options: Options,
  action: Exclude<MemberAction, 'case' | 'revoke-warning'>,
): { id: string } | string {
  // These take a user ID too, for someone who already left.
  const byId = ['ban', 'unban', 'history', 'warn', 'note'];
  if (!byId.includes(action)) {
    return { id: options.getUser('user', true).id };
  }
  const user = action === 'unban' ? null : options.getUser('user');
  const input = options.getString('user-id');
  if (user && input !== null) return 'Choose either `user` or `user-id`, not both.';
  if (user) return { id: user.id };
  if (input === null) return 'Choose a user or enter their user ID.';
  const id = parseModerationUserId(input);
  return id ? { id } : 'Enter a valid Discord user ID (use Copy User ID, not a mention).';
}

/** Reads and checks the options of a member write. Returns the reply text for bad input. */
export function parseMutation(
  db: Db,
  guildId: string,
  options: Options,
  action: MemberWriteAction,
): Mutation | string {
  const spec = memberActions[action];
  const inputText = options.getString(spec.input);
  const reason = inputText?.trim();
  if (!reason && (inputText !== null || spec.textRequired)) {
    return action === 'note' ? 'The staff note cannot be blank.' : 'The reason cannot be blank.';
  }
  if (reason && reason.length > memberLimits.textLength) {
    return `Keep the text to ${memberLimits.textLength} characters or fewer.`;
  }

  let durationMs = 0;
  if (action === 'timeout') {
    const parsed = parseModerationDuration(options.getString('duration', true), 'timeout');
    if (parsed === null) return moderationDurationHints.timeout;
    durationMs = parsed;
  }
  const banDuration = action === 'ban' ? options.getString('duration') : null;
  if (banDuration !== null) {
    const parsed = parseModerationDuration(banDuration, 'ban');
    if (parsed === null) return moderationDurationHints.ban;
    durationMs = parsed;
  }
  const deleteHours = action === 'ban' ? options.getInteger('delete-hours') : null;
  if (
    deleteHours !== null &&
    !memberLimits.deleteHourChoices.some((choice) => choice.value === deleteHours)
  ) {
    return 'Pick one of the choices for how many messages to delete.';
  }
  const defaults = moderationDmDefaults(db, guildId);
  const notify = options.getBoolean('notify');
  const includeReasonOption = options.getBoolean('include-reason');
  const includeReason = includeReasonOption ?? defaults.includeReason;
  // With appeals on, a ban DM carries the Appeal button, so bans DM unless staff say not to.
  const notifyDefault =
    defaults.notify || (action === 'ban' && appealsChannelId(db, guildId) !== undefined);
  const dm =
    spec.dm && (notify ?? notifyDefault)
      ? // Either option shows staff expect a DM, so one that can't be sent is worth a word.
        { includeReason, explicit: notify !== null || includeReasonOption !== null }
      : undefined;
  const fields = {
    reason: reason ?? 'No reason provided.',
    dm,
    ...(notify === null ? {} : { notify }),
    unusedIncludeReason: Boolean(spec.dm) && !dm && includeReasonOption !== null,
    durationMs,
    deleteHours: deleteHours ?? 0,
  };
  if (action === 'revoke-warning') {
    const relatedCaseId = options.getInteger('case', true);
    const warning = getCase(db, guildId, relatedCaseId);
    if (warning?.action !== 'warn' || warning.status !== 'applied') {
      return 'That case is not a recorded warning in this server.';
    }
    return { ...fields, action, relatedCaseId, targetId: warning.targetId };
  }
  const target = selectTarget(options, action);
  return typeof target === 'string' ? target : { ...fields, action, targetId: target.id };
}
