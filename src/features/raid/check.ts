import type { Guild, GuildMember } from 'discord.js';
import type { Db } from '../../db/index.js';
import { nukeAllowance } from '../antinuke/detect.js';
import { mentionList, plural } from '../logs/card-kit.js';
import { targetHierarchyProblem } from '../moderation/member-authority.js';
import { protectedTargetProblem } from '../moderation/member-write.js';
import { raidAuthority } from './authority.js';
import { raidLimits } from './config.js';
import { bannedAmong, membersAmong } from './lookups.js';

/** Users left out of a mass ban, by the reason given to staff. */
export type LeftOut = Map<string, string[]>;

export function leaveOut(leftOut: LeftOut, why: string, id: string): void {
  const ids = leftOut.get(why);
  if (ids) ids.push(id);
  else leftOut.set(why, [id]);
}

export const alreadyBanned = 'Already banned, so nothing changes for them.';

/** One line per reason, naming the first users and counting the rest. */
export const leftOutLines = (leftOut: LeftOut): string[] =>
  Array.from(
    leftOut,
    ([why, ids]) =>
      `- ${plural(ids.length, 'user')}: ${why} ${mentionList(ids, raidLimits.usersShown)}`,
  );

/** The checks of `/ban` on one target: not the caller, the owner or the bot, and the roles. */
export function massBanTargetProblem(
  guild: Guild,
  actor: GuildMember,
  bot: GuildMember,
  id: string,
  member: GuildMember | undefined,
): string | undefined {
  return (
    protectedTargetProblem({ actor, guild, botId: bot.id }, id) ??
    (member && targetHierarchyProblem(actor, bot, member, 'ban', guild.ownerId))
  );
}

/**
 * Why this many bans would set off anti-nuke against the staff member, or undefined. Each ban of
 * a list counts like one `/ban`, so without this a mass ban would be a way around the limit.
 */
export function massBanAllowanceProblem(
  guild: Guild,
  actorId: string,
  bans: number,
): string | undefined {
  const allowance = nukeAllowance(guild, actorId);
  if (!allowance || bans <= allowance.left) return undefined;
  const { left, threshold, windowSeconds } = allowance;
  return [
    `This would ban ${plural(bans, 'user')}, but anti-nuke leaves you ${left === 0 ? 'no bans' : plural(left, 'ban')} right now. Nobody was banned.`,
    `It acts on anyone who reaches ${threshold} bans, kicks or deletions in ${windowSeconds} seconds, and each user on the list counts.`,
    'The server owner can run this command, or trust you first with `/antinuke trust`.',
  ].join('\n');
}

export interface MassBanCheck {
  actor: GuildMember;
  bot: GuildMember;
  /** The targets that may be banned, in the order given. */
  ready: string[];
}

/**
 * Checks the staff member, the bot and every target against Discord as it is now, for the prompt
 * and again for Confirm. Adds the refused targets to `leftOut`. A string refuses the whole list.
 */
export async function checkMassBan(
  db: Db,
  guild: Guild,
  actorId: string,
  botId: string,
  ids: readonly string[],
  leftOut: LeftOut,
): Promise<MassBanCheck | string> {
  const authority = await raidAuthority(db, guild, actorId, botId, 'ban');
  if (typeof authority === 'string') return authority;
  const { actor, bot } = authority;
  const [members, banned] = await Promise.all([
    membersAmong(guild, ids).catch(() => undefined),
    bannedAmong(guild, ids).catch(() => undefined),
  ]);
  if (!members)
    return "I couldn't check which of these users are in the server. Nobody was banned.";
  if (!banned) return "I couldn't read this server's ban list. Nobody was banned.";
  const ready: string[] = [];
  for (const id of ids) {
    const why =
      massBanTargetProblem(guild, actor, bot, id, members.get(id)) ??
      (banned.has(id) ? alreadyBanned : undefined);
    if (why) leaveOut(leftOut, why, id);
    else ready.push(id);
  }
  return massBanAllowanceProblem(guild, actorId, ready.length) ?? { actor, bot, ready };
}
