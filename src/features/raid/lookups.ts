import type { Guild, GuildMember } from 'discord.js';
import { raidLimits } from './config.js';

/**
 * Which of `ids` are in the server now, read from Discord. Throws when it does not answer: an
 * unread user is never taken for someone who left, which would skip the role check.
 */
export async function membersAmong(
  guild: Guild,
  ids: readonly string[],
): Promise<Map<string, GuildMember>> {
  const found = new Map<string, GuildMember>();
  for (let start = 0; start < ids.length; start += raidLimits.membersPerRead) {
    const page = await guild.members.fetch({
      user: ids.slice(start, start + raidLimits.membersPerRead),
      time: raidLimits.memberReadMs,
    });
    for (const [id, member] of page) found.set(id, member);
  }
  return found;
}

const compareIds = (a: string, b: string) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);

/**
 * Which of `ids` are banned already. Reads the ban list from just before each user still unknown
 * (Discord lists it by user ID), so a short list costs one or two requests, not one per user.
 * Throws when Discord does not answer.
 */
export async function bannedAmong(guild: Guild, ids: readonly string[]): Promise<Set<string>> {
  const sorted = [...ids].sort(compareIds);
  const banned = new Set<string>();
  let next = 0;
  while (next < sorted.length) {
    const page = await guild.bans.fetch({
      after: String(BigInt(sorted[next] as string) - 1n),
      limit: raidLimits.bansPerRead,
      cache: false,
    });
    const last = page.size < raidLimits.bansPerRead ? undefined : page.lastKey();
    do {
      const id = sorted[next++] as string;
      if (page.has(id)) banned.add(id);
    } while (
      next < sorted.length &&
      (last === undefined || compareIds(sorted[next] as string, last) <= 0)
    );
  }
  return banned;
}
