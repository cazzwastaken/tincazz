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

export const channelLimits = { maxPurge: 100, maxDurationLength: 20, maxReason: 300 };

export type ModerationChannel = TextChannel | NewsChannel;
export type ChannelAction =
  | { type: 'purge'; count: number; authorId?: string }
  | { type: 'slowmode'; seconds: number }
  | { type: 'lock' | 'unlock' };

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

async function purgeCandidates(channel: ModerationChannel, { count, authorId }: Purge) {
  const recent = await channel.messages.fetch({ limit: count, cache: false });
  const now = Date.now();
  const ids: string[] = [];
  let checked = 0;
  for (const message of recent.values()) {
    if (checked === count) break;
    checked++;
    if (eligibleForPurge(message, now, authorId)) ids.push(message.id);
  }
  return { checked, ids };
}

function alreadyGone(error: unknown): boolean {
  return error instanceof DiscordAPIError && error.code === RESTJSONErrorCodes.UnknownMessage;
}

function rejected(error: unknown): boolean {
  return classifyDiscordError(error) === 'refused';
}

/** `deleted` is what was sent: confirmed when applied, possibly deleted when unknown. */
type PurgeResult = { status: Outcome['status']; deleted: number };

/**
 * Deletes the candidates in one request: the bulk route, or the single-message route for one
 * (the bulk route needs at least two). Discord applies a bulk delete all or nothing, so the
 * result is every candidate, none, or unknown. The case reason rides along, so the request is
 * never retried (`rest.ts`).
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
    } else {
      await channel.client.rest.post(Routes.channelBulkDelete(channel.id), {
        body: { messages: ids },
        reason,
      });
    }
    return { status: 'applied', deleted: ids.length };
  } catch (error) {
    // Someone else deleted the only message first: there was nothing left to delete.
    if (ids.length === 1 && alreadyGone(error)) return { status: 'applied', deleted: 0 };
    // Possibly applied: the card names what was sent, with its unconfirmed outcome.
    if (!rejected(error)) return { status: 'unknown', deleted: ids.length };
    // Nothing was deleted, so a real delete of these messages must be logged again.
    for (const id of ids) forgetOwnDelete(channel.id, id);
    return { status: 'failed', deleted: 0 };
  }
}

const messages = (n: number) => `${n} ${n === 1 ? 'message' : 'messages'}`;

function reportPurge(
  channel: ModerationChannel,
  checked: number,
  { status, deleted }: PurgeResult,
  authorId?: string,
): Outcome {
  const where = `<#${channel.id}>`;
  const detail: CaseDetail = { kind: 'purge', checked, deleted, authorId };
  if (status === 'applied') {
    return {
      status,
      summary: `Checked ${messages(checked)}, deleted ${deleted} in ${where}.`,
      detail,
    };
  }
  const summary =
    status === 'failed'
      ? `Checked ${messages(checked)}, deleted 0 in ${where}. Discord refused the delete. Check my permissions in the channel.`
      : `Checked ${messages(checked)} in ${where}, but I couldn't confirm the delete of ${messages(deleted)}. Check the channel before trying again.`;
  return { status, summary, detail };
}

function changeFailure(
  error: unknown,
  action: Exclude<ChannelAction['type'], 'purge'>,
  hadSnapshot = false,
): Outcome {
  const refused = rejected(error);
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

/** Run only for a freshly authorized target and while holding its in-process guard. */
export async function applyChannelAction(
  db: Db,
  channel: ModerationChannel,
  action: ChannelAction,
  request: Request,
): Promise<string> {
  const { guildId, id: targetId } = channel;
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
    if (!ids.length) {
      return `Checked ${messages(checked)}, deleted 0: none were eligible (pinned, 14 days old or more${action.authorId ? ', or from someone else' : ''}).`;
    }
    const reservation = reserve();
    if (!reservation) return notRecorded;
    const { created, entry } = reservation;
    if (!created) return alreadyRecorded(entry);
    const result = await deleteCandidates(channel, ids, auditReason(entry));
    return complete(entry, reportPurge(channel, checked, result, action.authorId));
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
      await channel.setRateLimitPerUser(seconds, auditReason(entry));
    } catch (error) {
      return complete(entry, changeFailure(error, 'slowmode'));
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
      'Restore those in Discord, then use `/mod-channel unlock` to clear the saved lock.'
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
        await writeLockPermissions(channel, lock, lock.overwriteExisted, auditReason(entry));
      } catch (error) {
        return complete(entry, changeFailure(error, 'unlock'));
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
    await writeLockPermissions(channel, lockedPermissions, true, auditReason(entry));
  } catch (error) {
    const outcome = changeFailure(error, 'lock', lock !== undefined);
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
