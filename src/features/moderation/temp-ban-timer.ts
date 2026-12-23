import { container } from '@sapphire/framework';
import {
  AuditLogEvent,
  type Client,
  DiscordAPIError,
  type Guild,
  PermissionFlagsBits,
  RESTJSONErrorCodes,
  Routes,
} from 'discord.js';
import { track } from '../../shutdown.js';
import { closeLiftedAppeals } from '../appeals/lifted.js';
import type { CaseOutcome } from '../logs/events.js';
import { logMod } from '../logs/index.js';
import {
  auditReason,
  caseByInteraction,
  finishCase,
  logCase,
  type ModerationCase,
  reserveCase,
} from './cases.js';
import { classifyDiscordError } from './discord-errors.js';
import { lockMember, unlockMember } from './member-locks.js';
import { ModerationDispatchRefused, withModerationDispatch } from './rest.js';
import {
  blockTempBan,
  countTempBans,
  deferTempBan,
  dueTempBans,
  getTempBan,
  nextTempBanAt,
  removeTempBan,
  type TempBan,
  tempBanAuditSince,
  unblockTempBans,
} from './temp-bans.js';

export const tempBanTimerLimits = {
  /** The longest sleep, so a clock change or a missed re-arm is caught within the hour. */
  maxSleepMs: 60 * 60_000,
  /** When to try again after the ban could not be read or the server is unavailable. */
  retryMs: 5 * 60_000,
  /**
   * When to try again after Discord refused to show the ban (Ban Members is missing). Without the
   * permission nothing is asked, so a retry is only a cache check; a ban read in the same server
   * sooner brings the blocked ones forward.
   */
  blockedRetryMs: 60 * 60_000,
  /** When to try again while a staff action for the same user is running. */
  busyRetryMs: 30_000,
  /** Pause after an expiry that sent an unban, so a backlog can't flood Discord. */
  gapMs: 1_000,
  /** Rows handled per wake; the timer wakes again at once while more are due. */
  perWake: 25,
  /** How long Discord keeps audit log entries: an older take-over can't be checked there. */
  auditRetentionMs: 45 * 24 * 60 * 60_000,
  /** Audit log pages of 100 bans read at most to identify the latest ban. */
  auditPages: 3,
};

/** The interaction ID of the unban that ends a timed ban, so it can only ever run once. */
export const expiryInteractionId = (banCaseId: number) => `expire:${banCaseId}`;

/** Whether a case was reserved by the timed ban timer rather than by staff. */
export const isExpiryCase = (entry: Pick<ModerationCase, 'interactionId'>) =>
  entry.interactionId.startsWith('expire:');

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms).unref?.());

type BanAudit = { ownAt: number | null; otherAt: number | null; complete: boolean };

/** Finds the newest ban and, for a written ban, the exact bot audit entry if still available. */
async function readBanAudit(
  guild: Guild,
  row: TempBan,
  since: number | null,
  botId: string,
): Promise<BanAudit> {
  const result: BanAudit = { ownAt: null, otherAt: null, complete: false };
  if (
    since === null ||
    row.provenance === 'legacy' ||
    (row.provenance === 'adopted' && row.confirmedAt !== since) ||
    !guild.members.me?.permissions.has(PermissionFlagsBits.ViewAuditLog)
  ) {
    return result;
  }
  const withinRetention = Date.now() - since <= tempBanTimerLimits.auditRetentionMs;
  const written = row.provenance === 'written';
  let before: string | undefined;
  // For our writes only an exact Discord audit match can bound the search: comparing audit
  // snowflakes to the local send time can miss both the original ban and newer replacements.
  let floor = written ? row.banAuditAt : since;
  try {
    for (let page = 0; page < tempBanTimerLimits.auditPages; page++) {
      const { entries } = await guild.fetchAuditLogs({
        type: AuditLogEvent.MemberBanAdd,
        limit: 100,
        ...(before ? { before } : {}),
      });
      for (const entry of entries.values()) {
        before = entry.id;
        const at = entry.createdTimestamp;
        if (floor !== null && at < floor) {
          result.complete = withinRetention;
          return result;
        }
        if (entry.targetId !== row.userId) continue;
        if (written && entry.executorId === botId && entry.reason === row.banReason) {
          result.ownAt ??= at;
          // Same-millisecond entries may not be in causal order, so read those too.
          floor = at;
        } else {
          result.otherAt ??= at;
          if (!written) return result;
        }
      }
      if (entries.size < 100) {
        result.complete = withinRetention;
        break;
      }
    }
  } catch {
    // Any entries already seen still matter, even if the full read failed.
  }
  return result;
}

function checkBanAudit(row: TempBan, audit: BanAudit): 'replaced' | 'unverifiable' | undefined {
  if (row.provenance !== 'written') {
    if (audit.otherAt !== null) return 'replaced';
    return audit.complete ? undefined : 'unverifiable';
  }

  const ownAt = Math.max(row.banAuditAt ?? 0, audit.ownAt ?? 0);
  const otherAt = Math.max(row.externalAuditAt ?? 0, audit.otherAt ?? 0);
  if (otherAt > 0) {
    if (ownAt > otherAt) return undefined;
    if (ownAt > 0 && otherAt > ownAt) return 'replaced';
    return 'unverifiable';
  }
  return ownAt > 0 || row.confirmedAt !== null ? undefined : 'unverifiable';
}

/**
 * Ends one timed ban: confirms the ban still exists and is the one Tincazz knows, reserves the
 * `unban` case (whose interaction ID stops a second run), and unbans once. Never replays an
 * uncertain write; a refused or uncertain one is left to staff through the mod log. Returns
 * whether it sent an unban, for pacing: a row that was only read or put off costs no pause.
 */
async function liftTempBan(client: Client, row: TempBan): Promise<boolean> {
  const { db, logger } = container;
  const { guildId, userId, caseId } = row;
  const botId = client.user?.id;
  const guild = client.guilds.cache.get(guildId);
  // Unavailable, or the bot was removed: keep the row. A departed server's data is purged later.
  if (!botId || !guild?.available) {
    deferTempBan(db, row, Date.now() + tempBanTimerLimits.retryMs);
    return false;
  }
  if (!lockMember(guildId, userId)) {
    deferTempBan(db, row, Date.now() + tempBanTimerLimits.busyRetryMs);
    return false;
  }
  try {
    // A staff action may have changed or removed it while it waited.
    const current = getTempBan(db, guildId, userId);
    if (current?.caseId !== caseId || current.expiresAt > Date.now()) return false;
    const interactionId = expiryInteractionId(caseId);
    // A previous run reserved the case but may have stopped before removing the row. Never replay.
    if (caseByInteraction(db, guildId, interactionId)) {
      removeTempBan(db, guildId, userId, caseId);
      return false;
    }

    // Without Ban Members, Discord only refuses (and counts the refusal against the bot).
    if (guild.members.me && !guild.members.me.permissions.has(PermissionFlagsBits.BanMembers)) {
      blocked(current);
      return false;
    }
    let banReason: string | null;
    try {
      banReason = (await guild.bans.fetch({ user: userId, force: true })).reason ?? null;
    } catch (error) {
      if (error instanceof DiscordAPIError && error.code === RESTJSONErrorCodes.UnknownBan) {
        // Lifted while nobody was watching: nothing left to do but close its appeals.
        removeTempBan(db, guildId, userId, caseId);
        unblockTempBans(db, guildId, Date.now());
        closeLiftedAppeals(db, guild, userId);
      } else if (error instanceof DiscordAPIError && error.status === 403) {
        blocked(current);
      } else {
        deferTempBan(db, current, Date.now() + tempBanTimerLimits.retryMs);
      }
      return false;
    }
    unblockTempBans(db, guildId, Date.now());
    const kept = (why: 'replaced' | 'unverifiable') => {
      if (removeTempBan(db, guildId, userId, caseId)) {
        void logMod(guildId, { type: 'temp_ban_kept', userId, caseId, why });
      }
      return false;
    };
    if (banReason !== current.banReason) return kept('replaced');
    const since = tempBanAuditSince(db, current);
    const audit = await readBanAudit(guild, current, since, botId);
    // Raw audit events can arrive while the reads are in flight. Use their newest evidence too.
    const latest = getTempBan(db, guildId, userId);
    if (latest?.caseId !== caseId) return false;
    const issue = checkBanAudit(latest, audit);
    if (issue) return kept(issue);

    let reserved: ReturnType<typeof reserveCase>;
    try {
      reserved = reserveCase(db, {
        guildId,
        interactionId,
        actorId: botId,
        targetId: userId,
        action: 'unban',
        reason: `The timed ban from case #${caseId} ended.`,
        relatedCaseId: caseId,
        createdAt: Date.now(),
      });
    } catch {
      logger.error(`Could not record the end of timed ban case ${guildId}/${caseId}`);
      deferTempBan(db, current, Date.now() + tempBanTimerLimits.retryMs);
      return false;
    }
    if (!reserved.created) {
      removeTempBan(db, guildId, userId, caseId);
      return false;
    }
    const { entry } = reserved;

    let status: 'applied' | 'failed' | 'unknown' = 'applied';
    let outcome: CaseOutcome | undefined;
    let invalidated = false;
    const route = Routes.guildBan(guildId, userId);
    try {
      await withModerationDispatch(
        {
          retryRateLimit: false,
          allow: (url, method) => {
            if (method !== 'DELETE' || !url.endsWith(route) || !guild.available) return false;
            // Keep the row live while REST queues the request, so an audit event can revoke it.
            const active = getTempBan(db, guildId, userId);
            invalidated = active?.caseId !== caseId || checkBanAudit(active, audit) !== undefined;
            return !invalidated;
          },
        },
        () => guild.bans.remove(userId, auditReason(entry)),
      );
    } catch (error) {
      if (error instanceof ModerationDispatchRefused) {
        status = 'failed';
        outcome = invalidated
          ? { kind: 'skipped', reason: 'The timed ban changed while the unban was queued.' }
          : { kind: 'refused', why: 'denied' };
      } else if (classifyDiscordError(error) === 'refused') {
        status = 'failed';
        const gone =
          error instanceof DiscordAPIError && error.code === RESTJSONErrorCodes.UnknownBan;
        outcome = { kind: 'refused', why: gone ? 'not-banned' : 'denied' };
      } else {
        status = 'unknown';
        outcome = { kind: 'unconfirmed' };
      }
    }
    let saved: ModerationCase | undefined;
    try {
      saved = finishCase(db, guildId, entry.id, status);
    } catch {
      logger.error(`Could not save moderation outcome for case ${guildId}/${entry.id}`);
    }
    if (!saved) outcome = { kind: 'unsaved', status };
    if (saved?.status === 'applied') closeLiftedAppeals(db, guild, userId, saved.id);
    else if (outcome?.kind === 'refused' && outcome.why === 'not-banned') {
      // Lifted another way during the read, while this write held off the unban event.
      closeLiftedAppeals(db, guild, userId);
    }
    void logCase(saved ?? entry, { automatic: true, ...(outcome ? { outcome } : {}) });
    removeTempBan(db, guildId, userId, caseId);
    return !invalidated;
  } finally {
    unlockMember(guildId, userId);
  }
}

/** Keeps a ban Discord won't show for a long while, and tells staff once per blocked episode. */
function blocked(row: TempBan) {
  const { db } = container;
  const now = Date.now();
  const retryAt = now + tempBanTimerLimits.blockedRetryMs;
  if (blockTempBan(db, row, retryAt, now)) {
    void logMod(row.guildId, {
      type: 'temp_ban_blocked',
      waiting: countTempBans(db, row.guildId),
      retryAt,
    });
  }
}

/**
 * Lifts the timed bans due now, a few at a time, pausing only after a sent unban. A row that fails
 * is put off on its own, so it never holds back the others.
 */
async function liftDueTempBans(client: Client, stopped: () => boolean) {
  let sent = false;
  for (const row of dueTempBans(container.db, Date.now(), tempBanTimerLimits.perWake)) {
    if (stopped()) return;
    if (sent && tempBanTimerLimits.gapMs > 0) await wait(tempBanTimerLimits.gapMs);
    try {
      sent = await liftTempBan(client, row);
    } catch {
      sent = false;
      container.logger.warn(`Could not lift timed ban case ${row.guildId}/${row.caseId}`);
      // Put off only this row. If even that fails, the wake fails and the timer backs off.
      deferTempBan(container.db, row, Date.now() + tempBanTimerLimits.retryMs);
    }
  }
}

/**
 * Starts the timed ban timer: it sleeps until the next expiry (at most an hour), lifts what is due
 * and sleeps again, and is re-armed whenever a timed ban changes. Due rows are caught up at once,
 * so call it after pending cases were recovered at startup. Returns a stop function.
 */
export function startTempBanTimer(client: Client): () => void {
  container.moderationTempBanTimer?.stop();
  const { logger } = container;
  let timer: NodeJS.Timeout | undefined;
  let running = false;
  let stopped = false;
  let failed = false;

  const arm = () => {
    if (stopped || running) return;
    clearTimeout(timer);
    timer = undefined;
    let next: number | undefined;
    try {
      next = nextTempBanAt(container.db);
    } catch {
      logger.warn('Could not read the next timed ban');
      next = Date.now() + tempBanTimerLimits.retryMs;
    }
    if (next === undefined) return;
    let delay = Math.min(Math.max(next - Date.now(), 0), tempBanTimerLimits.maxSleepMs);
    // After a failed run, wait before trying the same rows again instead of spinning.
    if (failed) delay = Math.max(delay, tempBanTimerLimits.retryMs);
    timer = setTimeout(() => void wake(), delay);
    timer.unref?.();
  };

  const wake = async () => {
    timer = undefined;
    running = true;
    failed = false;
    try {
      await track(liftDueTempBans(client, () => stopped));
    } catch {
      failed = true;
      logger.warn('Lifting timed bans failed');
    } finally {
      running = false;
      arm();
    }
  };

  const handle = {
    rearm: arm,
    stop: () => {
      stopped = true;
      clearTimeout(timer);
      if (container.moderationTempBanTimer === handle) container.moderationTempBanTimer = undefined;
    },
  };
  container.moderationTempBanTimer = handle;
  arm();
  return handle.stop;
}
