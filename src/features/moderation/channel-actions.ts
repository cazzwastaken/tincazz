import { container } from '@sapphire/framework';
import {
  ChannelType,
  Constants,
  DiscordAPIError,
  type Message,
  type NewsChannel,
  RESTJSONErrorCodes,
  Routes,
  type TextChannel,
} from 'discord.js';
import type { Db, DbOrTx } from '../../db/index.js';
import { durationText } from '../duration/index.js';
import type { CaseDetail } from '../logs/index.js';
import { statusLabels } from './case-views.js';
import {
  auditReason,
  caseByInteraction,
  finishCase,
  logCase,
  type ModerationCase,
  reserveCase,
} from './cases.js';
import {
  clearChannelLock,
  describeLockPermissions,
  lockBypass,
  lockBypassText,
  lockedPermissions,
  readLockPermissions,
  sameLockPermissions,
  saveChannelLock,
  savedChannelLock,
  writeLockPermissions,
} from './channel-locks.js';
import { classifyDiscordError } from './discord-errors.js';
import { forgetOwnDelete, markOwnDelete } from './own-deletes.js';
import { ModerationDispatchRefused, withModerationDispatch } from './rest.js';

export const channelLimits = { maxPurge: 100, maxDurationLength: 20, maxReason: 300 };

export type ModerationChannel = TextChannel | NewsChannel;
export type ChannelAction =
  | {
      type: 'purge';
      count: number;
      /** Only messages newer than this one are checked; it stays. */
      untilId?: string;
      authorId?: string;
      skipIds?: readonly string[];
    }
  | { type: 'slowmode'; seconds: number }
  | { type: 'lock' | 'unlock' };

export interface AuthorizedChannel {
  channel: ModerationChannel;
  problem(): string | undefined;
}

type Purge = Extract<ChannelAction, { type: 'purge' }>;
type Request = Pick<ModerationCase, 'actorId' | 'interactionId' | 'reason'>;
type Outcome = {
  status: Exclude<ModerationCase['status'], 'pending'>;
  summary: string;
  detail?: CaseDetail;
};

/** Discord refuses a whole bulk delete if one message is too old, so stay a minute clear of it. */
const bulkAgeMarginMs = 60_000;

function eligibleForPurge(message: Message<true>, now: number, authorId?: string): boolean {
  return (
    !message.pinned &&
    now - message.createdTimestamp < Constants.MaxBulkDeletableMessageAge - bulkAgeMarginMs &&
    (!authorId || message.author.id === authorId) &&
    message.deletable
  );
}

async function purgeCandidates(
  channel: ModerationChannel,
  { count, untilId, authorId, skipIds = [] }: Purge,
) {
  // Messages that are part of the command itself (a prefix line, its prompt) are neither
  // counted nor deleted, so the prompt's own buttons survive the purge.
  const limit = Math.min(channelLimits.maxPurge, count + skipIds.length);
  const recent = await channel.messages.fetch({ limit, cache: false });
  const now = Date.now();
  const until = untilId === undefined ? undefined : BigInt(untilId);
  const ids: string[] = [];
  let checked = 0;
  // A short page is the whole channel, so nothing newer than the `until` message is left out.
  let complete = until === undefined || recent.size < limit;
  for (const message of recent.values()) {
    // By position, not by ID: the message may have been deleted since the prompt.
    if (until !== undefined && BigInt(message.id) <= until) {
      complete = true;
      break;
    }
    if (checked === count) break;
    if (skipIds.includes(message.id)) continue;
    checked++;
    if (eligibleForPurge(message, now, authorId)) ids.push(message.id);
  }
  return { checked, ids, complete };
}

function alreadyGone(error: unknown): boolean {
  return error instanceof DiscordAPIError && error.code === RESTJSONErrorCodes.UnknownMessage;
}

/**
 * Why a purge can't stop at this message. An ID that is no message here (a user's, or from another
 * channel) still has a position, so it would silently purge up to the limit.
 */
export async function untilProblem(
  channel: ModerationChannel,
  messageId: string,
): Promise<string | undefined> {
  try {
    await channel.messages.fetch({ message: messageId, cache: false });
    return undefined;
  } catch (error) {
    return alreadyGone(error)
      ? `I can't find that message in <#${channel.id}>.`
      : 'I could not read that message. Try again in a moment.';
  }
}

function rejected(error: unknown): boolean {
  return classifyDiscordError(error) === 'refused';
}

type PurgeResult =
  | { status: 'applied'; deleted: 0 | 1 }
  | { status: 'applied'; submitted: number }
  | { status: 'unknown'; submitted: number }
  | { status: 'failed'; blocked: boolean };

/**
 * Deletes the candidates in one request: the bulk route, or the single-message route for one
 * (the bulk route needs at least two). Bulk success confirms the request, not how many IDs
 * still existed when Discord processed it. Never replay an uncertain write (`rest.ts`).
 */
async function deleteCandidates(
  channel: ModerationChannel,
  ids: readonly string[],
  reason: string,
): Promise<PurgeResult> {
  // Marked first, so the message logs neither report nor quote what the purge removes.
  for (const id of ids) markOwnDelete(channel.id, id);
  try {
    const [only] = ids;
    if (ids.length === 1 && only) {
      await channel.client.rest.delete(Routes.channelMessage(channel.id, only), { reason });
      return { status: 'applied', deleted: 1 };
    }
    await channel.client.rest.post(Routes.channelBulkDelete(channel.id), {
      body: { messages: ids },
      reason,
    });
    return { status: 'applied', submitted: ids.length };
  } catch (error) {
    const gone = ids.length === 1 && alreadyGone(error);
    // Possibly applied: the card names what was sent, with its unconfirmed outcome.
    if (!gone && !rejected(error)) return { status: 'unknown', submitted: ids.length };
    // Nothing was deleted by the bot, so restore logging of these IDs.
    for (const id of ids) forgetOwnDelete(channel.id, id);
    if (gone) return { status: 'applied', deleted: 0 };
    return { status: 'failed', blocked: error instanceof ModerationDispatchRefused };
  }
}

const messages = (n: number) => `${n} ${n === 1 ? 'message' : 'messages'}`;

/** Added when a purge hit its limit before the `until` message. */
const incompleteText =
  " That's the most I check at once, so older messages, back to the one you named, may be left.";

function reportPurge(
  channel: ModerationChannel,
  checked: number,
  result: PurgeResult,
  authorId?: string,
  dispatchProblem?: string,
): Outcome {
  const where = `<#${channel.id}>`;
  const { status } = result;
  const submitted = 'submitted' in result;
  const count = submitted ? result.submitted : 'deleted' in result ? result.deleted : 0;
  const detail: CaseDetail = {
    kind: 'purge',
    checked,
    counted: submitted ? 'submitted' : 'deleted',
    count,
    authorId,
  };
  const scanned = `Checked ${messages(checked)}`;
  const summary =
    status === 'applied'
      ? submitted
        ? `${scanned}, submitted ${messages(count)} for deletion in ${where}.`
        : `${scanned}, deleted ${count} in ${where}.`
      : status === 'unknown'
        ? `${scanned} in ${where}, but I couldn't confirm the delete of ${messages(count)}. Check the channel before trying again.`
        : result.blocked
          ? `${dispatchProblem ?? 'The moderation request is no longer valid.'} Nothing was deleted.`
          : `${scanned}, deleted 0 in ${where}. Discord refused the delete. Check my permissions in the channel.`;
  return { status, summary, detail };
}

function changeFailure(
  error: unknown,
  action: Exclude<ChannelAction['type'], 'purge'>,
  hadSnapshot = false,
  dispatchProblem?: string,
): Outcome {
  const refused = rejected(error);
  if (error instanceof ModerationDispatchRefused) {
    return {
      status: 'failed',
      summary: `${dispatchProblem ?? 'The moderation request is no longer valid.'} No Discord change was sent.`,
    };
  }
  const change = action === 'slowmode' ? 'slowmode change' : `channel ${action}`;
  const permissions =
    action === 'slowmode'
      ? 'Check my channel permissions.'
      : 'I need Manage Roles in this channel. Discord may also require the affected sending and thread permissions at the server or category level unless I have a Manage Roles overwrite here.';
  const recovery =
    action === 'unlock' || (action === 'lock' && (hadSnapshot || !refused))
      ? ' The saved snapshot was retained.'
      : '';
  const summary = refused
    ? `Discord rejected the ${change}. ${permissions}${recovery}`
    : `I couldn't confirm the ${change}. Check the channel before retrying.${recovery}`;
  return { status: refused ? 'failed' : 'unknown', summary };
}

type Reservation = ReturnType<typeof reserveCase>;
const notRecorded = "I couldn't record the case. No Discord action was sent.";

export function alreadyRecorded(entry: ModerationCase): string {
  return `This interaction already has case #${entry.id} (${statusLabels[entry.status]}). I didn't repeat it.`;
}

/** Authorizes and applies one action while the caller holds the channel's in-process guard. */
export async function applyChannelAction(
  db: Db,
  action: ChannelAction,
  request: Request,
  authorize: () => Promise<AuthorizedChannel | string>,
): Promise<string> {
  const authorized = await authorize();
  const noAction = (text: string) =>
    action.type === 'purge' ? `${text} Nothing was deleted.` : text;
  if (typeof authorized === 'string') return noAction(authorized);
  const { channel } = authorized;
  const { guildId, id: targetId } = channel;
  const problem = authorized.problem();
  if (problem) return noAction(problem);
  let dispatchProblem: string | undefined;
  const submit = <T>(write: () => Promise<T>, context = authorized) =>
    withModerationDispatch(
      {
        allow() {
          dispatchProblem = context.problem();
          return dispatchProblem === undefined;
        },
      },
      write,
    );
  const existing = caseByInteraction(db, guildId, request.interactionId);
  if (existing) return alreadyRecorded(existing);

  const reserveIn = (tx: DbOrTx) =>
    reserveCase(tx, { ...request, guildId, targetId, action: action.type, createdAt: Date.now() });
  // A database error can carry the staff reason as a SQL parameter, and Sapphire would log it.
  const reserve = (run: () => Reservation = () => reserveIn(db)): Reservation | undefined => {
    try {
      return run();
    } catch {
      container.logger.error(
        `Could not record moderation interaction ${request.interactionId} in ${guildId}`,
      );
      return undefined;
    }
  };

  const complete = (entry: ModerationCase, outcome: Outcome, clearLockAt?: number) => {
    let saved: ModerationCase | undefined;
    try {
      saved =
        clearLockAt !== undefined
          ? db.transaction((tx) => {
              clearChannelLock(tx, channel, clearLockAt);
              return finishCase(tx, guildId, entry.id, outcome.status);
            })
          : finishCase(db, guildId, entry.id, outcome.status);
    } catch {
      // The Discord change cannot be rolled back merely because the local write failed.
      container.logger.error(`Could not save moderation outcome for case ${guildId}/${entry.id}`);
    }
    if (!saved) {
      // Without a saved outcome the row stays pending; the mod log keeps the only trace.
      void logCase(entry, {
        detail: outcome.detail,
        outcome: { kind: 'unsaved', status: outcome.status },
      });
      return `Case #${entry.id}: ${outcome.summary} I couldn't save the result of case #${entry.id}. Check Discord’s audit log before trying again.`;
    }
    if (saved.status !== 'failed') {
      void logCase(saved, {
        detail: outcome.detail,
        outcome: saved.status === 'unknown' ? { kind: 'unconfirmed' } : undefined,
      });
    }
    return `Case #${entry.id}: ${outcome.summary}`;
  };

  if (action.type === 'purge') {
    const scan = await purgeCandidates(channel, action).catch(() => null);
    if (!scan) return 'I could not read the recent messages. Nothing was deleted.';
    const { checked, ids } = scan;
    const more = scan.complete ? '' : incompleteText;
    if (!ids.length) {
      return `Checked ${messages(checked)}, deleted 0: none were eligible (pinned, 14 days old or more${action.authorId ? ', or from someone else' : ''}).${more}`;
    }
    const current = await authorize();
    if (typeof current === 'string') return noAction(current);
    const finalProblem = current.problem();
    if (finalProblem) return noAction(finalProblem);
    const reservation = reserve();
    if (!reservation) return notRecorded;
    const { created, entry } = reservation;
    if (!created) return alreadyRecorded(entry);
    const result = await submit(
      () => deleteCandidates(current.channel, ids, auditReason(entry)),
      current,
    );
    const outcome = reportPurge(channel, checked, result, action.authorId, dispatchProblem);
    if (outcome.status === 'applied') outcome.summary += more;
    return complete(entry, outcome);
  }

  if (action.type === 'slowmode') {
    if (channel.type !== ChannelType.GuildText)
      return 'Slowmode is only available in text channels.';
    const { seconds } = action;
    const length = durationText(seconds * 1000);
    if (channel.rateLimitPerUser === seconds) {
      return seconds
        ? `Slowmode is already ${length} in <#${targetId}>.`
        : 'Slowmode is already off.';
    }
    const reservation = reserve();
    if (!reservation) return notRecorded;
    const { created, entry } = reservation;
    if (!created) return alreadyRecorded(entry);
    try {
      await submit(() => channel.setRateLimitPerUser(seconds, auditReason(entry)));
    } catch (error) {
      return complete(entry, changeFailure(error, 'slowmode', false, dispatchProblem));
    }
    return complete(entry, {
      status: 'applied',
      summary: seconds
        ? `Set slowmode to ${length} in <#${targetId}>.`
        : `Turned off slowmode in <#${targetId}>.`,
      detail: { kind: 'slowmode', seconds },
    });
  }

  const lock = savedChannelLock(db, channel);
  const current = readLockPermissions(channel);
  const denied = sameLockPermissions(current, lockedPermissions);
  const original = lock && sameLockPermissions(current, lock);
  if (lock && !denied && !original) {
    return (
      `The @everyone permissions in <#${targetId}> no longer match the lock. I didn't overwrite them. ` +
      `Saved states: ${describeLockPermissions(lock)}. ` +
      'Restore those in Discord, then use `/unlock` to clear the saved lock.'
    );
  }

  if (action.type === 'unlock') {
    if (!lock) return `There is no saved lock for <#${targetId}>. I didn't change its permissions.`;
    const reservation = reserve();
    if (!reservation) return notRecorded;
    const { created, entry } = reservation;
    if (!created) return alreadyRecorded(entry);
    // A previous request may have restored Discord's state without clearing the snapshot.
    if (!original) {
      try {
        await submit(() =>
          writeLockPermissions(channel, lock, lock.overwriteExisted, auditReason(entry)),
        );
      } catch (error) {
        return complete(entry, changeFailure(error, 'unlock', true, dispatchProblem));
      }
    }
    const sync = channel.parentId ? ' Check that it syncs with its category again.' : '';
    const summary = original
      ? `The original permissions are already back in <#${targetId}>. Cleared the saved lock.${sync}`
      : `Unlocked <#${targetId}>.${sync}`;
    return complete(
      entry,
      {
        status: 'applied',
        summary,
        detail: {
          kind: 'unlock',
          alreadyRestored: Boolean(original),
          inCategory: !!channel.parentId,
        },
      },
      lock.createdAt,
    );
  }

  if (denied) {
    const scope = lock
      ? `<#${targetId}> is already locked.`
      : `@everyone already can't post in <#${targetId}>, so no lock was saved.`;
    return `${scope}${lockBypassText(lockBypass(channel))}`;
  }
  // Commit the case and original state before the remote write. Never replace a saved snapshot.
  const reservation = lock
    ? reserve()
    : reserve(() =>
        db.transaction((tx) => {
          const result = reserveIn(tx);
          if (result.created) saveChannelLock(tx, channel, current, result.entry.createdAt);
          return result;
        }),
      );
  if (!reservation) return notRecorded;
  const { created, entry } = reservation;
  if (!created) return alreadyRecorded(entry);
  try {
    await submit(() => writeLockPermissions(channel, lockedPermissions, true, auditReason(entry)));
  } catch (error) {
    const outcome = changeFailure(error, 'lock', lock !== undefined, dispatchProblem);
    const failedSnapshotAt = !lock && outcome.status === 'failed' ? entry.createdAt : undefined;
    return complete(entry, outcome, failedSnapshotAt);
  }
  const bypass = lockBypass(channel);
  const sync = channel.parentId ? ' It may no longer sync with its category.' : '';
  return complete(entry, {
    status: 'applied',
    summary: `Locked <#${targetId}>: @everyone can't send messages or create threads.${lockBypassText(bypass)}${sync}`,
    detail: {
      kind: 'lock',
      bypassRoles: bypass.roles,
      bypassMembers: bypass.members,
      inCategory: !!channel.parentId,
    },
  });
}
