import { setImmediate as nextTurn } from 'node:timers/promises';
import { container } from '@sapphire/framework';
import { type Client, RESTJSONErrorCodes } from 'discord.js';
import { eq } from 'drizzle-orm';
import type { Db } from '../../db/index.js';
import { wallets } from '../../db/schema.js';
import { purgeWallet } from '../economy/prune.js';
import { findWallet } from '../economy/wallets.js';
import { memberPages } from '../giveaways/discord.js';
import { logEconomy } from '../logs/send.js';
import {
  newestActionAt,
  purgeMemberActions,
  socialLimits,
  staleActionUsers,
} from '../social/counts.js';
import { members } from './config.js';
import { markDeparted, markPresent } from './departures.js';

export interface ReconcileWallet {
  userId: string;
  departedAt: number | null;
}

export interface ReconcilePlan {
  depart: string[];
  restore: string[];
  purge: string[];
}

export function planReconcile(
  list: readonly ReconcileWallet[],
  memberIds: ReadonlySet<string>,
  now: number,
): ReconcilePlan {
  const plan: ReconcilePlan = { depart: [], restore: [], purge: [] };
  for (const wallet of list) {
    const present = memberIds.has(wallet.userId);
    if (wallet.departedAt === null) {
      if (!present) plan.depart.push(wallet.userId);
    } else if (present) {
      plan.restore.push(wallet.userId);
    } else if (now - wallet.departedAt >= members.graceMs) {
      plan.purge.push(wallet.userId);
    }
  }
  return plan;
}

export interface ReconcileGuild {
  id: string;
  memberCount: number;
  /** Only its REST client is used, to list the members. */
  client: Client<true>;
  members: {
    fetch(options: { user: string; force: true }): Promise<unknown>;
  };
}

export interface ReconcileResult {
  departed: number;
  restored: number;
  purged: string[];
  coinsRemoved: number;
}

/** Syncs wallets with the guild roster. Returns undefined, changing nothing, if the roster is unreliable. */
export async function reconcileGuild(
  db: Db,
  guild: ReconcileGuild,
  now: number,
): Promise<ReconcileResult | undefined> {
  // Listed over REST, keeping the IDs only: a gateway fetch of the whole roster would leave every
  // member cached until the next restart. A page that fails ends the run with nothing changed.
  const memberIds = new Set<string>();
  try {
    for await (const page of memberPages(guild.client, guild.id)) {
      for (const { user } of page) memberIds.add(user.id);
      // A large server is many pages: let gateway events and interactions run in between.
      await nextTurn();
    }
  } catch (error) {
    container.logger.warn(`reconcile: could not fetch members of ${guild.id}`, error);
    return undefined;
  }
  if (guild.memberCount <= 0 || memberIds.size < members.minFetchRatio * guild.memberCount) {
    container.logger.warn(
      `reconcile: member fetch for ${guild.id} looks incomplete (${memberIds.size}/${guild.memberCount})`,
    );
    return undefined;
  }

  const resultPlan = db.transaction((tx) => {
    const list = tx
      .select({ userId: wallets.userId, departedAt: wallets.departedAt })
      .from(wallets)
      .where(eq(wallets.guildId, guild.id))
      .all();
    const plan = planReconcile(list, memberIds, now);
    for (const userId of plan.depart) markDeparted(tx, guild.id, userId, now);
    for (const userId of plan.restore) markPresent(tx, guild.id, userId);
    return { departed: plan.depart.length, restored: plan.restore.length, candidates: plan.purge };
  });

  const result: ReconcileResult = {
    departed: resultPlan.departed,
    restored: resultPlan.restored,
    purged: [],
    coinsRemoved: 0,
  };
  for (const userId of resultPlan.candidates) {
    const presence = await confirmPresence(guild, userId);
    if (presence === 'present') {
      if (markPresent(db, guild.id, userId)) result.restored++;
      continue;
    }
    if (presence === 'unknown') continue;
    db.transaction((tx) => {
      const departedAt = findWallet(tx, guild.id, userId)?.departedAt;
      if (departedAt == null || now - departedAt < members.graceMs) return;
      result.coinsRemoved += purgeWallet(tx, guild.id, userId, now);
      purgeMemberActions(tx, guild.id, userId);
      result.purged.push(userId);
    });
  }

  // Social action counts of users who never had a wallet here: nothing marks when they left, so
  // their newest count stands in. One who comes back after the grace period starts from zero.
  // Stalest first, capped on purges and, more loosely, on lookups (REST calls), so users Discord
  // still has hold back the rest only when more than `lookupsPerRun` of them sit in front. A
  // failed lookup is skipped; `failedLookupsPerRun` of them end the run early (an outage or a rate
  // limit).
  const before = now - members.graceMs;
  let purgedActions = 0;
  let lookups = 0;
  let failedLookups = 0;
  for (const userId of staleActionUsers(db, guild.id, memberIds, before)) {
    if (purgedActions >= socialLimits.purgesPerRun || lookups >= socialLimits.lookupsPerRun) break;
    lookups++;
    const presence = await confirmPresence(guild, userId);
    if (presence === 'unknown') {
      if (++failedLookups >= socialLimits.failedLookupsPerRun) break;
      continue;
    }
    if (presence !== 'absent') continue;
    const purged = db.transaction((tx) => {
      if (findWallet(tx, guild.id, userId)) return false;
      const newest = newestActionAt(tx, guild.id, userId);
      if (newest === undefined || newest >= before) return false;
      purgeMemberActions(tx, guild.id, userId);
      return true;
    });
    if (purged) purgedActions++;
  }

  if (result.departed || result.restored || result.purged.length) {
    void logEconomy(guild.id, { type: 'reconcile_summary', ...result });
  }
  return result;
}

/**
 * Asks Discord for one member: `absent` only on Unknown Member or Unknown User (a deleted account is
 * no member either), `unknown` on any other error.
 */
async function confirmPresence(
  guild: ReconcileGuild,
  userId: string,
): Promise<'present' | 'absent' | 'unknown'> {
  try {
    await guild.members.fetch({ user: userId, force: true });
    return 'present';
  } catch (error) {
    if (
      error &&
      typeof error === 'object' &&
      'code' in error &&
      (error.code === RESTJSONErrorCodes.UnknownMember ||
        error.code === RESTJSONErrorCodes.UnknownUser)
    ) {
      return 'absent';
    }
    container.logger.warn(
      `reconcile: could not confirm absence of ${userId} in ${guild.id}`,
      error,
    );
    return 'unknown';
  }
}
