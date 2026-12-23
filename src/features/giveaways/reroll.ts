import { container } from '@sapphire/framework';
import type { Client } from 'discord.js';
import { poolFingerprint } from './draw.js';
import { drawPool } from './loyalty.js';
import { drawWinners } from './runner.js';
import {
  type GiveawayKey,
  getGiveaway,
  giveawayWinnerIds,
  giveawayWinners,
  recordReroll,
} from './store.js';

export type RerollRefusal =
  'not-ended' | 'coins' | 'drop' | 'no-eligible' | 'roles-gone' | 'not-a-winner' | 'busy';

export type RerollResult =
  { ok: true; winners: string[]; replaced: string[] } | { ok: false; reason: RerollRefusal };

export interface RerollOptions {
  /** Replace only this current winner; without it every current winner is redrawn. */
  replace?: string;
  now: number;
  /** The time when the draw is recorded, after its member lookups. Defaults to `now`. */
  clock?: () => number;
}

/**
 * Redraws an ended classic giveaway without a coin prize (those coins are paid). The pool is
 * every entrant never drawn before, each pick verified like the draw. Without `replace` it is a
 * full redo: every current winner (claimed ones included) gives way, as many as there are new
 * winners, up to the winner count. The runner announces the new round; the caller logs it. Busy
 * while the latest round is unannounced or when another redraw lands first.
 */
export async function rerollGiveaway(
  client: Client<true>,
  row: GiveawayKey,
  { replace, now, clock = () => now }: RerollOptions,
): Promise<RerollResult> {
  const { db } = container;
  const current = getGiveaway(db, row.guildId, row.id);
  if (current?.status !== 'ended') return { ok: false, reason: 'not-ended' };
  if (current.kind === 'drop') return { ok: false, reason: 'drop' };
  if (current.coinPrize !== null) return { ok: false, reason: 'coins' };

  const drawn = giveawayWinners(db, current.guildId, current.id);
  const holders = giveawayWinnerIds(drawn);
  if (replace !== undefined && !holders.includes(replace)) {
    return { ok: false, reason: 'not-a-winner' };
  }
  // The runner has not announced the last redraw yet; the store refuses another one until then.
  if (current.announcedRound < current.round) return { ok: false, reason: 'busy' };
  const pool = drawPool(db, current, now, new Set(drawn.map((winner) => winner.userId)));
  const slots = replace === undefined ? current.winnerCount : 1;
  const { winners, missingRoleIds } = await drawWinners(client, db, current, pool, slots, now);
  if (winners.length === 0) {
    return { ok: false, reason: missingRoleIds.length > 0 ? 'roles-gone' : 'no-eligible' };
  }

  const replaced = replace === undefined ? holders.slice(0, winners.length) : [replace];
  const next = recordReroll(
    db,
    current,
    { replaced, winners, poolHash: poolFingerprint(pool) },
    clock(),
  );
  return next ? { ok: true, winners, replaced } : { ok: false, reason: 'busy' };
}
