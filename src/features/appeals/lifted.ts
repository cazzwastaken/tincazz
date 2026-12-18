import { container } from '@sapphire/framework';
import type { Guild } from 'discord.js';
import type { Db } from '../../db/index.js';
import { lockMember, unlockMember } from '../moderation/member-locks.js';
import { refreshAppealCard } from './card-history.js';
import { type Appeal, markAppealsLifted } from './store.js';

/**
 * Closes a user's open appeals once their ban is lifted another way than Accept (an unban case, a
 * timed ban's end, an unban in Discord), then updates their cards in the background: the appeals
 * of bans before `unbanCaseId`, or every one when Discord says the user is no longer banned.
 * Nobody is told: the user is unbanned. Never throws, since the unban already happened.
 */
export function closeLiftedAppeals(
  db: Db,
  guild: Guild,
  userId: string,
  unbanCaseId?: number,
): void {
  let closed: Appeal[];
  try {
    closed = markAppealsLifted(db, guild.id, userId, { unbanCaseId, now: Date.now() });
  } catch {
    container.logger.error(`Could not close the appeals of a lifted ban in ${guild.id}`);
    return;
  }
  for (const appeal of closed) void refreshAppealCard(db, guild, appeal);
}

/**
 * Discord says the user is no longer banned (`guildBanRemove`). A Tincazz action for them still
 * running (an unban, a timed ban's end) closes their appeals itself, naming its case, so this one
 * skips them then.
 */
export function appealBanRemoved(db: Db, guild: Guild, userId: string): void {
  if (!lockMember(guild.id, userId)) return;
  try {
    closeLiftedAppeals(db, guild, userId);
  } finally {
    unlockMember(guild.id, userId);
  }
}
