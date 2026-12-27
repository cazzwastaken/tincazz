import type { ContainerBuilder } from 'discord.js';
import type { Db } from '../../db/index.js';
import { track } from '../../shutdown.js';
import { getOrCreateWallet } from '../economy/wallets.js';
import { spinLogEvent } from '../logs/economy.js';
import { logEconomy } from '../logs/send.js';
import { jackpotRoleId } from '../settings/store.js';
import { parseBet } from './bet.js';
import { announcementCard, wagerCard } from './cards.js';
import { wager } from './config.js';
import { playWager, type Spin } from './play.js';
import type { RandomInt } from './roll.js';

export interface SpinRequest {
  guildId: string;
  userId: string;
  /** Absent or blank means the default bet. */
  bet?: string;
}

export interface SpinMessages {
  card: ContainerBuilder;
  /** The win message, sent after the card: it waits until Discord answered about the role. */
  announcement?: () => Promise<ContainerBuilder>;
}

export interface SpinOptions {
  /** Called only on a jackpot in a guild that has a jackpot role set. Must not reject. */
  assignJackpotRole: (roleId: string) => Promise<boolean>;
  randomInt?: RandomInt;
}

export interface SettledSpin {
  played: Spin;
  /** The guild's jackpot role, when one is set. */
  jackpotRoleId?: string;
  /**
   * Set only on a jackpot with a role set: whether the role could be assigned. A promise, because
   * the card must not wait for it: Discord drops an interaction not answered within 3 seconds.
   */
  roleAssigned?: Promise<boolean>;
}

/**
 * Settles one spin. Bet and funds errors propagate before anything is written; the jackpot role is
 * requested only after the spin has committed. It sends no log: commands and buttons use
 * `settleLoggedSpin`.
 */
export async function settleSpin(
  db: Db,
  request: SpinRequest,
  now: number,
  options: SpinOptions,
): Promise<SettledSpin> {
  const { guildId, userId } = request;
  const bet = request.bet?.trim() || String(wager.defaultBet);

  const played = playWager(
    db,
    guildId,
    userId,
    parseBet(bet, getOrCreateWallet(db, guildId, userId, now).balance, wager),
    now,
    options.randomInt,
  );

  const roleId = jackpotRoleId(db, guildId);
  const jackpot = played.evaluation.result === 'jackpot';
  const roleAssigned =
    jackpot && roleId !== undefined ? options.assignJackpotRole(roleId) : undefined;
  return { played, jackpotRoleId: roleId, roleAssigned };
}

/**
 * Settles one spin and sends its economy log line, whatever becomes of the reply: every path
 * (`/gamba`, `?gamba`, the buttons) logs a jackpot, once it is known whether the role was given.
 */
export async function settleLoggedSpin(
  db: Db,
  request: SpinRequest,
  now: number,
  options: SpinOptions,
): Promise<SettledSpin> {
  const settled = await settleSpin(db, request, now, options);
  // Fire and forget, after the commit: a slow or broken log channel never delays or fails a spin.
  const log = (roleAssigned?: boolean) => {
    const event = spinLogEvent(request.userId, settled.played, roleAssigned);
    if (event) void logEconomy(request.guildId, event);
  };
  if (settled.roleAssigned) void track(settled.roleAssigned.then(log));
  else log();
  return settled;
}

/** Settles one spin and builds its v2 card messages. */
export async function spin(
  db: Db,
  request: SpinRequest,
  now: number,
  options: SpinOptions,
): Promise<SpinMessages> {
  const {
    played,
    roleAssigned,
    jackpotRoleId: roleId,
  } = await settleLoggedSpin(db, request, now, options);
  const { userId } = request;
  const { result } = played.evaluation;
  const card = wagerCard(userId, played);
  const announced = result === 'triple' || result === 'jackpot';
  return announced
    ? {
        card,
        announcement: async () => announcementCard(userId, played, await roleAssigned, roleId),
      }
    : { card };
}
