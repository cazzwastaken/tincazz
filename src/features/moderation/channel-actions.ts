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
import { markOwnDelete } from './own-deletes.js';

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

function eligibleForPurge(message: Message<true>, now: number, authorId?: string): boolean {
  return (
    !message.pinned &&
    now - message.createdTimestamp < Constants.MaxBulkDeletableMessageAge &&
    (!authorId || message.author.id === authorId) &&
    message.deletable
  );
}

async function purgeCandidates(channel: ModerationChannel, { count, authorId }: Purge) {
  const recent = await channel.messages.fetch({ limit: count, cache: false });
  const now = Date.now();
  const ids: string[] = [];
  let scanned = 0;
  for (const message of recent.values()) {
    if (scanned++ === count) break;
    if (eligibleForPurge(message, now, authorId)) ids.push(message.id);
  }
  return ids;
}

function alreadyGone(error: unknown): boolean {
  return error instanceof DiscordAPIError && error.code === RESTJSONErrorCodes.UnknownMessage;
}

function rejected(error: unknown): boolean {
  return classifyDiscordError(error) === 'refused';
}

type PurgeResult = { deleted: number; stopped?: 'read' | 'rejected' | 'unknown' };

async function deleteCandidates(
  channel: ModerationChannel,
  ids: readonly string[],
  reason: string,
  authorId?: string,
): Promise<PurgeResult> {
  // The bulk route returns no per-message result. Keep one request in flight and count only
  // confirmed deletes; a concurrent removal or new pin must not count as our deletion.
  let deleted = 0;
  for (const id of ids) {
    let message: Message<true>;
    try {
      message = await channel.messages.fetch({ message: id, force: true, cache: false });
    } catch (error) {
      if (alreadyGone(error)) continue;
      return { deleted, stopped: 'read' };
    }
    // Recheck immediately before the DELETE. Discord has no conditional delete for a pin race.
    if (!eligibleForPurge(message, Date.now(), authorId)) continue;
    markOwnDelete(channel.id, id);
    try {
      await channel.client.rest.delete(Routes.channelMessage(channel.id, id), { reason });
      deleted++;
    } catch (error) {
      if (alreadyGone(error)) continue;
      return { deleted, stopped: rejected(error) ? 'rejected' : 'unknown' };
    }
  }
  return { deleted };
}

function reportPurge(
  channel: ModerationChannel,
  { deleted, stopped }: PurgeResult,
  authorId?: string,
): Outcome {
  const amount = `${deleted} ${deleted === 1 ? 'message' : 'messages'}`;
  const detail: CaseDetail = { kind: 'purge', deleted, authorId, stopped };
  if (!stopped) {
    return { status: 'applied', summary: `Deleted ${amount} in <#${channel.id}>.`, detail };
  }
  const why =
    stopped === 'unknown'
      ? 'The last delete could not be confirmed. Check the channel before retrying.'
      : stopped === 'read'
        ? 'I could not verify the next message.'
        : 'Discord refused the next delete.';
  return {
    status: stopped === 'unknown' ? 'unknown' : deleted > 0 ? 'applied' : 'failed',
    summary: `Confirmed deletion of ${amount} in <#${channel.id}>. Purge stopped. ${why}`,
    detail,
  };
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

function alreadyRecorded(entry: ModerationCase): string {
  return `This interaction already has case #${entry.id} (${entry.status}). I didn't repeat it.`;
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
    const candidates = await purgeCandidates(channel, action).catch(() => null);
    if (!candidates) return 'I could not read the recent messages. Nothing was deleted.';
    if (!candidates.length)
      return 'Deleted 0 messages. None of the messages checked were eligible.';
    const reservation = reserve();
    if (!reservation) return notRecorded;
    const { created, entry } = reservation;
    if (!created) return alreadyRecorded(entry);
    const result = await deleteCandidates(channel, candidates, auditReason(entry), action.authorId);
    return complete(entry, reportPurge(channel, result, action.authorId));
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
