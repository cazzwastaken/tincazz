import { container } from '@sapphire/framework';
import { type Client, DiscordAPIError, type Guild, RESTJSONErrorCodes, Routes } from 'discord.js';
import { track } from '../../shutdown.js';
import { antinukeRoleWrite } from '../antinuke/role-lock.js';
import { heldBackRoleIds } from '../antinuke/store.js';
import { logConfig } from '../logs/send.js';
import { ModerationDispatchRefused, withModerationDispatch } from '../moderation/rest.js';
import { botCannotAssign, botFacts, roleFacts } from '../settings/autorole.js';
import { shopRoleTimerLimits } from './config.js';
import { confirmGiven, confirmNotGiven } from './role-outcome.js';
import {
  blockPurchase,
  duePurchases,
  endPurchase,
  getPurchase,
  liveShopPurchases,
  nextPurchaseAt,
  postponePurchase,
  type RolePurchase,
  resumePendingPurchases,
  unblockPurchases,
} from './role-store.js';

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms).unref?.());

const later = (row: RolePurchase, ms: number) =>
  postponePurchase(container.db, row, Date.now() + ms);

/** What a missing member, role or server means: there is nothing left to give or take back. */
const goneCodes: ReadonlySet<number | string> = new Set([
  RESTJSONErrorCodes.UnknownMember,
  RESTJSONErrorCodes.UnknownUser,
  RESTJSONErrorCodes.UnknownRole,
]);
const isGone = (error: unknown) => error instanceof DiscordAPIError && goneCodes.has(error.code);

declare module '@sapphire/pieces' {
  interface Container {
    shopRoleTimer?: { rearm(): void; stop(): void };
  }
}

/** A purchase without a clear answer: reads the member, and only what it shows decides. */
async function settlePurchase(guild: Guild, row: RolePurchase): Promise<void> {
  const { guildId, userId, roleId } = row;
  if (antinukeRoleWrite(guildId, userId)) return later(row, shopRoleTimerLimits.retryMs);
  let has: boolean;
  try {
    const member = await guild.members.fetch({ user: userId, force: true });
    // Held back by a quarantine means it had been given.
    has =
      member.roles.cache.has(roleId) || heldBackRoleIds(container.db, guildId, userId).has(roleId);
  } catch (error) {
    if (!isGone(error)) return later(row, shopRoleTimerLimits.retryMs);
    has = false;
  }
  // The request may have started, and even ended without an answer, while this read was under way:
  // both move the next try, and this read may be older than the role.
  const current = getPurchase(container.db, row.id);
  if (current?.status !== 'pending' || current.nextTryAt !== row.nextTryAt) return;
  if (has) confirmGiven(row.id);
  else confirmNotGiven(row.id, 'absent');
}

/** Time is up: takes the role back. Returns whether a request was sent, for pacing. */
async function expirePurchase(guild: Guild, row: RolePurchase): Promise<boolean> {
  const { db } = container;
  const { id, guildId, userId, roleId } = row;
  const role = guild.roles.cache.get(roleId);
  if (!role) {
    endPurchase(db, id, Date.now());
    return false;
  }
  if (antinukeRoleWrite(guildId, userId)) {
    later(row, shopRoleTimerLimits.retryMs);
    return false;
  }
  // Anti-nuke took it and may give it back: only then is there something to take.
  if (heldBackRoleIds(db, guildId, userId).has(roleId)) {
    later(row, shopRoleTimerLimits.blockedRetryMs);
    return false;
  }
  const problem = guild.members.me ? botCannotAssign(roleFacts(role), botFacts(guild)) : undefined;
  if (problem) {
    blocked(row, problem);
    return false;
  }
  let sent = false;
  const route = Routes.guildMemberRole(guildId, userId, roleId);
  try {
    await withModerationDispatch(
      {
        retryRateLimit: false,
        allow: (url, method) => {
          if (method !== 'DELETE' || !url.endsWith(route) || !guild.available) return false;
          // Renewed, ended or quarantined while the request was queued.
          const current = getPurchase(db, id);
          if (current?.status !== 'active' || current.expiresAt === null) return false;
          if (current.expiresAt > Date.now()) return false;
          if (antinukeRoleWrite(guildId, userId)) return false;
          if (heldBackRoleIds(db, guildId, userId).has(roleId)) return false;
          sent = true;
          return true;
        },
      },
      () =>
        guild.members.removeRole({
          user: userId,
          role: roleId,
          reason: `Role shop purchase #${id} ran out`,
        }),
    );
  } catch (error) {
    if (!isGone(error)) {
      if (
        error instanceof DiscordAPIError &&
        error.status === 403 &&
        !(error instanceof ModerationDispatchRefused)
      ) {
        blocked(row, 'Discord refused to let me take it back.');
      } else {
        // Removing a role twice is harmless, so an unclear answer is simply asked again.
        later(row, shopRoleTimerLimits.retryMs);
      }
      return sent;
    }
  }
  endPurchase(db, id, Date.now());
  unblockPurchases(db, row, Date.now());
  return sent;
}

/** Tries again in an hour, and tells staff once per blocked episode of the role. */
function blocked(row: RolePurchase, reason: string) {
  const { db } = container;
  const now = Date.now();
  if (blockPurchase(db, row, now + shopRoleTimerLimits.blockedRetryMs, now)) {
    void logConfig(row.guildId, {
      type: 'shop_role_expiry_blocked',
      roleId: row.roleId,
      waiting: liveShopPurchases(db, row.guildId, row.roleId),
      reason,
    });
  }
}

/** Works through what is due, a few rows at a time; a row that fails is put off on its own. */
async function handleDuePurchases(client: Client, stopped: () => boolean) {
  const { db, logger } = container;
  let sent = false;
  for (const { id } of duePurchases(db, Date.now(), shopRoleTimerLimits.perWake)) {
    if (stopped()) return;
    if (sent && shopRoleTimerLimits.gapMs > 0) await wait(shopRoleTimerLimits.gapMs);
    sent = false;
    // It may have changed while the rows before it were handled.
    const row = getPurchase(db, id);
    if (!row || row.nextTryAt === null || row.nextTryAt > Date.now()) continue;
    try {
      const guild = client.guilds.cache.get(row.guildId);
      // Unavailable, or the bot was removed: keep the row. A departed server is purged later.
      if (!guild?.available) later(row, shopRoleTimerLimits.retryMs);
      else if (row.status === 'pending') await settlePurchase(guild, row);
      else sent = await expirePurchase(guild, row);
    } catch {
      logger.warn(`Could not handle shop purchase ${id}`);
      // If even this fails, the wake fails and the timer backs off.
      later(row, shopRoleTimerLimits.retryMs);
    }
  }
}

/**
 * Starts the role shop timer: it settles purchases Discord never clearly answered and takes timed
 * roles back, sleeps until the next one (at most an hour) and is re-armed by every purchase. Call
 * it before the first press is handled: rows still `pending` then are from the last process.
 * Returns a stop function.
 */
export function startShopRoleTimer(client: Client): () => void {
  container.shopRoleTimer?.stop();
  const { logger } = container;
  let timer: NodeJS.Timeout | undefined;
  let running = false;
  let stopped = false;
  let failed = false;
  try {
    resumePendingPurchases(container.db, Date.now() + shopRoleTimerLimits.settleAfterMs);
  } catch {
    logger.error('Could not resume pending shop purchases');
  }

  const arm = () => {
    if (stopped || running) return;
    clearTimeout(timer);
    timer = undefined;
    let next: number | undefined;
    try {
      next = nextPurchaseAt(container.db);
    } catch {
      logger.warn('Could not read the next shop purchase');
      next = Date.now() + shopRoleTimerLimits.retryMs;
    }
    if (next === undefined) return;
    let delay = Math.min(Math.max(next - Date.now(), 0), shopRoleTimerLimits.maxSleepMs);
    // After a failed run, wait before trying the same rows again instead of spinning.
    if (failed) delay = Math.max(delay, shopRoleTimerLimits.retryMs);
    timer = setTimeout(() => void wake(), delay);
    timer.unref?.();
  };

  const wake = async () => {
    timer = undefined;
    running = true;
    failed = false;
    try {
      await track(handleDuePurchases(client, () => stopped));
    } catch {
      failed = true;
      logger.warn('Handling shop purchases failed');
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
      if (container.shopRoleTimer === handle) container.shopRoleTimer = undefined;
    },
  };
  container.shopRoleTimer = handle;
  arm();
  return handle.stop;
}
