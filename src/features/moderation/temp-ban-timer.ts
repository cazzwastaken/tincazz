import { container } from '@sapphire/framework';
import {
  AuditLogEvent,
  type Client,
  DiscordAPIError,
  type Guild,
  PermissionFlagsBits,
  RESTJSONErrorCodes,
} from 'discord.js';
import type { CaseOutcome } from '../logs/events.js';
import { logMod } from '../logs/index.js';
import {
  auditReason,
  finishCase,
  getCase,
  logCase,
  type ModerationCase,
  reserveCase,
} from './cases.js';
import { classifyDiscordError } from './discord-errors.js';
import { lockMember, unlockMember } from './member-locks.js';
import { moderationAuditPrefix } from './rest.js';
import {
  blockTempBan,
  countTempBans,
  deferTempBan,
  dueTempBans,
  getTempBan,
  nextTempBanAt,
  removeTempBan,
  type TempBan,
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
  /** Audit log pages of 100 bans read at most to look for a newer ban. */
  auditPages: 3,
};

/** The interaction ID of the unban that ends a timed ban, so it can only ever run once. */
export const expiryInteractionId = (banCaseId: number) => `expire:${banCaseId}`;

/** Whether a case was reserved by the timed ban timer rather than by staff. */
export const isExpiryCase = (entry: Pick<ModerationCase, 'interactionId'>) =>
  entry.interactionId.startsWith('expire:');

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms).unref?.());

/** `Tincazz case #12 (`: the start of every audit reason Tincazz sends (see `auditReason`). */
const caseReasonPrefix = new RegExp(`^${moderationAuditPrefix}\\d+ \\(`);

/** The case prefix of a ban Tincazz sent, or undefined for one it took over. */
const ownPrefix = (reason: string | null) => reason?.match(caseReasonPrefix)?.[0];

/**
 * Whether Discord still holds the ban Tincazz knows. A ban Tincazz sent is recognised by its case
 * prefix alone, in case Discord stores the audit reason slightly differently; any other ban (one
 * Tincazz took over) must keep the exact reason it had.
 */
function sameBan(fetched: string | null, known: string | null): boolean {
  const ours = ownPrefix(known);
  if (ours) return (fetched ?? '').startsWith(ours);
  return (fetched ?? '').trim() === (known ?? '').trim();
}

/**
 * Whether the audit log shows someone other than this bot banning the user after `since`, when the
 * take-over was saved: `replaced`, `clear`, or `unknown` when it can't be told (no View Audit Log,
 * a failed read, too old for the audit log, or more bans than the pages read).
 */
async function bannedAgainSince(
  guild: Guild,
  userId: string,
  since: number,
  botId: string,
): Promise<'replaced' | 'clear' | 'unknown'> {
  if (!guild.members.me?.permissions.has(PermissionFlagsBits.ViewAuditLog)) return 'unknown';
  if (Date.now() - since > tempBanTimerLimits.auditRetentionMs) return 'unknown';
  let before: string | undefined;
  try {
    for (let page = 0; page < tempBanTimerLimits.auditPages; page++) {
      const { entries } = await guild.fetchAuditLogs({
        type: AuditLogEvent.MemberBanAdd,
        limit: 100,
        ...(before ? { before } : {}),
      });
      let last: string | undefined;
      let size = 0;
      // Newest first.
      for (const entry of entries.values()) {
        size++;
        last = entry.id;
        if (entry.createdTimestamp <= since) return 'clear';
        if (entry.targetId === userId && entry.executorId !== botId) return 'replaced';
      }
      if (size < 100 || !last) return 'clear';
      before = last;
    }
  } catch {
    return 'unknown';
  }
  return 'unknown';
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
        // Lifted while nobody was watching: nothing left to do.
        removeTempBan(db, guildId, userId, caseId);
        unblockTempBans(db, guildId, Date.now());
      } else if (error instanceof DiscordAPIError && error.status === 403) {
        blocked(current);
      } else {
        deferTempBan(db, current, Date.now() + tempBanTimerLimits.retryMs);
      }
      return false;
    }
    unblockTempBans(db, guildId, Date.now());
    const kept = (why: 'replaced' | 'unverifiable') => {
      removeTempBan(db, guildId, userId, caseId);
      void logMod(guildId, { type: 'temp_ban_kept', userId, caseId, why });
      return false;
    };
    // Someone replaced the ban unseen (the bot was offline or can't read the audit log).
    if (!sameBan(banReason, current.banReason)) return kept('replaced');
    if (!ownPrefix(current.banReason)) {
      // A ban Tincazz took over carries no case prefix, so the same reason can be a newer ban
      // (replaced while the bot was offline). Ask the audit log; without an answer, only a reason
      // that tells bans apart is enough to lift it.
      const since = getCase(db, guildId, caseId)?.createdAt ?? 0;
      const check = await bannedAgainSince(guild, userId, since, botId);
      if (check === 'replaced') return kept('replaced');
      if (check === 'unknown' && !(current.banReason ?? '').trim()) return kept('unverifiable');
    }

    let reserved: { created: boolean; entry: ModerationCase } | undefined;
    try {
      reserved = db.transaction((tx) => {
        // Raw audit events can take ownership away while the Discord reads are in flight.
        if (!removeTempBan(tx, guildId, userId, caseId)) return undefined;
        return reserveCase(tx, {
          guildId,
          interactionId: expiryInteractionId(caseId),
          actorId: botId,
          targetId: userId,
          action: 'unban',
          reason: `The timed ban from case #${caseId} ended.`,
          relatedCaseId: caseId,
          createdAt: Date.now(),
        });
      });
    } catch {
      logger.error(`Could not record the end of timed ban case ${guildId}/${caseId}`);
      deferTempBan(db, current, Date.now() + tempBanTimerLimits.retryMs);
      return false;
    }
    // An earlier run already reserved it; its result is in that case. Never send it again.
    if (!reserved?.created) return false;
    const { entry } = reserved;

    let status: 'applied' | 'failed' | 'unknown' = 'applied';
    let outcome: CaseOutcome | undefined;
    try {
      await guild.bans.remove(userId, auditReason(entry));
    } catch (error) {
      if (classifyDiscordError(error) === 'refused') {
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
    void logCase(saved ?? entry, { automatic: true, ...(outcome ? { outcome } : {}) });
    return true;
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
      await liftDueTempBans(client, () => stopped);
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
