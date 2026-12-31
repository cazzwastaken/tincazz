import { type APIGuildMember, type Guild, type GuildMember, SnowflakeUtil } from 'discord.js';
import { memberPages } from '../giveaways/discord.js';
import { aiChat } from './config.js';

/** What a lookup may know of a member. Nothing about moderation (a timeout, say) is kept. */
export interface RosterMember {
  id: string;
  username: string;
  globalName: string | null;
  nickname: string | null;
  bot: boolean;
  roleIds: readonly string[];
  /** Epoch milliseconds; null when Discord does not say. */
  joinedAt: number | null;
  createdAt: number;
  boostingSince: number | null;
}

export interface Roster {
  members: readonly RosterMember[];
  /** False when the server has more members than are read. */
  complete: boolean;
}

const time = (iso: string | null | undefined) => (iso ? Date.parse(iso) : null);

function fromApi({ user, nick, roles, joined_at, premium_since }: APIGuildMember): RosterMember {
  return {
    id: user.id,
    username: user.username,
    globalName: user.global_name,
    nickname: nick ?? null,
    bot: user.bot ?? false,
    roleIds: roles,
    joinedAt: time(joined_at),
    createdAt: SnowflakeUtil.timestampFrom(user.id),
    boostingSince: time(premium_since),
  };
}

/** A discord.js member in the same shape. Its role cache lists @everyone, which is left out. */
export function fromMember(member: GuildMember): RosterMember {
  return {
    id: member.id,
    username: member.user.username,
    globalName: member.user.globalName,
    nickname: member.nickname,
    bot: member.user.bot,
    roleIds: [...member.roles.cache.keys()].filter((id) => id !== member.guild.id),
    joinedAt: member.joinedTimestamp,
    createdAt: SnowflakeUtil.timestampFrom(member.id),
    boostingSince: member.premiumSinceTimestamp,
  };
}

/**
 * Rosters read lately, per server object. The member cache of discord.js is not the membership
 * after a restart and must not be filled (root AGENTS.md, "Caches"), so the list is paged over
 * REST into this small copy, dropped after `rosterTtlMs`. A read in progress is shared.
 */
const rosters = new Map<string, { reading: Promise<Roster>; timer?: NodeJS.Timeout }>();

/** Drops a copy and its timer, which would otherwise keep the whole list in memory until it fires. */
function forget(guildId: string) {
  clearTimeout(rosters.get(guildId)?.timer);
  rosters.delete(guildId);
}

async function readRoster(guild: Guild): Promise<Roster> {
  const members: RosterMember[] = [];
  let pages = 0;
  for await (const page of memberPages(guild.client, guild.id)) {
    for (const member of page) members.push(fromApi(member));
    pages++;
    if (pages === aiChat.lookups.rosterPages) {
      return { members, complete: members.length >= guild.memberCount };
    }
  }
  return { members, complete: true };
}

/** The server's members, from the copy when it is fresh. Rejects when Discord refuses the list. */
export function roster(guild: Guild): Promise<Roster> {
  const known = rosters.get(guild.id);
  if (known) return known.reading;
  // Bounded: the one read longest ago makes room.
  if (rosters.size >= aiChat.lookups.maxRosters) {
    const oldest = rosters.keys().next().value;
    if (oldest !== undefined) forget(oldest);
  }
  const { id } = guild;
  const entry: { reading: Promise<Roster>; timer?: NodeJS.Timeout } = {
    reading: readRoster(guild),
  };
  rosters.set(id, entry);
  // An entry evicted while it was being read gets no timer. A failed read is not remembered; the
  // caller sees the rejection.
  entry.reading.then(
    () => {
      if (rosters.get(id) !== entry) return;
      entry.timer = setTimeout(() => forget(id), aiChat.lookups.rosterTtlMs);
      entry.timer.unref();
    },
    () => {
      if (rosters.get(id) === entry) forget(id);
    },
  );
  return entry.reading;
}

/** Forgets every copy (tests). */
export function clearRosters() {
  for (const id of [...rosters.keys()]) forget(id);
}
