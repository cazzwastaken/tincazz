import type { Db } from '../../src/db/index.js';
import {
  enterGiveaway,
  type Giveaway,
  type NewGiveaway,
  queueGiveaway,
  updateGiveaway,
} from '../../src/features/giveaways/store.js';

/** Everything `NewGiveaway` sets beyond what `openGiveaway` takes positionally. */
export type GiveawayOptions = Omit<
  Partial<NewGiveaway>,
  'creationId' | 'guildId' | 'channelId' | 'hostId' | 'prize' | 'startsAt'
>;

/** An open giveaway posted as `messageId` (also its creation ID), ending at `endsAt`. */
export function openGiveaway(
  db: Db,
  guildId: string,
  channelId: string,
  messageId: string,
  prize: string,
  hostId: string,
  endsAt: number,
  now: number,
  options: GiveawayOptions = {},
): Giveaway {
  const row = queueGiveaway(
    db,
    {
      durationMs: 60_000,
      ...options,
      guildId,
      channelId,
      creationId: messageId,
      prize,
      hostId,
    },
    now,
  );
  const opened = updateGiveaway(db, row, { status: 'open', messageId, endsAt });
  if (!opened) throw new Error('Could not open test giveaway');
  return opened;
}

/** Enters each user once with one entry, `step` ms apart from `now`; returns each outcome. */
export function enterAll(db: Db, row: Giveaway, userIds: string[], now: number, step = 1) {
  return userIds.map((userId, index) => enterGiveaway(db, row, userId, 1, now + index * step));
}
