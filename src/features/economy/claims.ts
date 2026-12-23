import type { ContainerBuilder } from 'discord.js';
import type { Db } from '../../db/index.js';
import { claimBailout } from './bailout.js';
import { bailoutCard, claimErrorText, collectCard, dailyCard } from './cards.js';
import { claimCollect } from './collect.js';
import { claimDaily } from './daily.js';

export type ClaimKind = 'daily' | 'collect' | 'bailout';

/** The claim's success card, or the text of an expected refusal (shown as an error). */
export type ClaimOutcome = { card: ContainerBuilder } | { error: string };

const claims: Record<
  ClaimKind,
  (db: Db, guildId: string, userId: string, now: number) => ContainerBuilder
> = {
  daily: (db, guildId, userId, now) => dailyCard(claimDaily(db, guildId, userId, now), userId),
  collect: (db, guildId, userId, now) => collectCard(claimCollect(db, guildId, userId, now)),
  bailout: (db, guildId, userId, now) => bailoutCard(claimBailout(db, guildId, userId, now)),
};

/** The one claim path of the slash commands, the prefix commands and the card's Collect button. */
export function runClaim(
  kind: ClaimKind,
  db: Db,
  guildId: string,
  userId: string,
  now: number,
): ClaimOutcome {
  try {
    return { card: claims[kind](db, guildId, userId, now) };
  } catch (error) {
    const text = claimErrorText(error);
    if (text === undefined) {
      throw error;
    }
    return { error: text };
  }
}
