import { container } from '@sapphire/framework';
import { type Guild, type GuildMember, PermissionFlagsBits } from 'discord.js';
import type { Db } from '../../db/index.js';
import { quarantineRefusal } from '../antinuke/store.js';
import { moderatorProblem, timedOutModerator } from '../moderation/member-authority.js';
import { botProblem, timedOutBot } from '../moderation/member-write.js';

declare module '@sapphire/pieces' {
  interface Container {
    /** `ban:<guildId>` and `pause:<guildId>` while that raid tool is running there. */
    raidRuns?: Set<string>;
  }
}

/**
 * Runs `work` unless the same tool is already running in the server; undefined when it is. On the
 * container, so every loaded copy of this module shares the guard.
 */
export async function onePerServer<T>(
  tool: 'ban' | 'pause',
  guildId: string,
  work: () => Promise<T>,
): Promise<T | undefined> {
  container.raidRuns ??= new Set();
  const runs = container.raidRuns;
  const key = `${tool}:${guildId}`;
  if (runs.has(key)) return undefined;
  runs.add(key);
  try {
    return await work();
  } finally {
    runs.delete(key);
  }
}

/** What a raid tool needs from both the staff member and the bot. */
export type RaidPower = 'pause' | 'ban';

const canManage = (member: GuildMember) => member.permissions.has(PermissionFlagsBits.ManageGuild);

/**
 * Why this staff member may not use the tool, from a current member; undefined when they may.
 * `status` only reads, so a quarantined member may still use it.
 */
export function raidStaffProblem(
  db: Db,
  guildId: string,
  actorId: string,
  actor: GuildMember | undefined,
  power: RaidPower | 'status',
): string | undefined {
  const problem = power === 'ban' ? moderatorProblem(actor, 'ban') : timedOutModerator(actor);
  if (problem) return problem;
  if (!actor || !canManage(actor)) return 'You need **Manage Server** in this server.';
  return power === 'status' ? undefined : quarantineRefusal(db, guildId, actorId);
}

/** Why the bot can't do it. Discord asks for Manage Server on a bulk ban too, not only a pause. */
export function raidBotProblem(bot: GuildMember | undefined, power: RaidPower): string | undefined {
  if (!bot) return "I couldn't check my permissions in this server. No action was taken.";
  const problem = power === 'ban' ? botProblem(bot, 'ban') : timedOutBot(bot);
  if (problem) return problem;
  return canManage(bot)
    ? undefined
    : 'I need **Manage Server** in this server: Discord requires it for this.';
}

/** Reads the staff member, the bot, the owner and the roles afresh, then checks both. */
export async function raidAuthority(
  db: Db,
  guild: Guild,
  actorId: string,
  botId: string,
  power: RaidPower,
): Promise<{ actor: GuildMember; bot: GuildMember } | string> {
  const [actor, bot, guildRead] = await Promise.all([
    guild.members.fetch({ user: actorId, force: true }).catch(() => undefined),
    guild.members.fetch({ user: botId, force: true }).catch(() => undefined),
    guild.fetch().then(
      () => true,
      () => false,
    ),
  ]);
  const problem =
    raidStaffProblem(db, guild.id, actorId, actor, power) ?? raidBotProblem(bot, power);
  if (problem) return problem;
  if (!guildRead || !actor || !bot) {
    return "I couldn't refresh this server's settings. No action was taken.";
  }
  return { actor, bot };
}
