import {
  ChannelType,
  type Guild,
  type GuildBasedChannel,
  type GuildMember,
  OverwriteType,
  PermissionFlagsBits,
  type Role,
} from 'discord.js';
import { z } from 'zod';
import type { Db } from '../../db/index.js';
import { isHoneypotChannel } from '../honeypot/index.js';
import { leaderboardCategories } from '../stats/config.js';
import { leaderboardPage } from '../stats/leaderboard.js';
import { playerProfile } from '../stats/profile.js';
import { cleanDisplayName } from '../ui/names.js';
import { aiChat } from './config.js';
import { fromMember, type RosterMember, roster } from './server-roster.js';
import type { ToolCall, ToolDefinition, ToolRound } from './tools.js';

/** Where a lookup runs: the server, the channel the answer is posted in, and who asked. */
export interface LookupScope {
  db: Db;
  guild: Guild;
  /** The channel asked in; for a thread, its parent. */
  channelId: string;
  askerId: string;
  now: number;
}

/** A lookup that found nothing usable: the model reads the message and can try again. */
class LookupError extends Error {}

const text = z.string().trim().max(200);
const optional = <T extends z.ZodType>(schema: T) =>
  // Models send null or "" for a field they leave out.
  z.preprocess((value) => (value === null || value === '' ? undefined : value), schema.optional());
const flag = optional(
  z.preprocess((v) => (v === 'true' ? true : v === 'false' ? false : v), z.boolean()),
);
const day = optional(
  z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}/, 'use YYYY-MM-DD')
    .transform((value) => Date.parse(`${value.slice(0, 10)}T00:00:00Z`))
    .refine((value) => !Number.isNaN(value), 'use a real date'),
);

const memberSorts = [
  'newest_join',
  'oldest_join',
  'newest_account',
  'oldest_account',
  'name',
] as const;

const findArgs = z.object({
  name: optional(text),
  role: optional(text),
  without_role: optional(text),
  joined_after: day,
  joined_before: day,
  account_created_after: day,
  boosting: flag,
  bots: flag,
  sort: optional(z.enum(memberSorts)),
  limit: optional(z.coerce.number().int().min(1)),
});
const memberArgs = z.object({ member: optional(text) });
const queryArgs = z.object({ query: optional(text) });
const boardArgs = z.object({
  board: z.enum(leaderboardCategories),
  page: optional(z.coerce.number().int().min(1)),
});

const memberField = {
  type: 'string',
  description: 'A user ID, a <@ID> mention or a name. Leave out for the person asking.',
};
const dayField = (description: string) => ({
  type: 'string',
  description: `${description} (YYYY-MM-DD, UTC)`,
});

const tool = (
  name: string,
  description: string,
  properties: Record<string, unknown> = {},
  required: string[] = [],
): ToolDefinition => ({
  type: 'function',
  function: { name, description, parameters: { type: 'object', properties, required } },
});

/** What the model may call. All of it reads; nothing here may ever change a server. */
export const lookupTools: readonly ToolDefinition[] = [
  tool(
    'server_info',
    'Facts about this Discord server: owner, creation date, member count, boosts, description.',
  ),
  tool(
    'find_members',
    'Search or list members of this server and count the matches. Filters combine; with none it lists everyone, newest first.',
    {
      name: { type: 'string', description: 'Part of a nickname, display name or username' },
      role: { type: 'string', description: 'Only members with this role (name or ID)' },
      without_role: { type: 'string', description: 'Only members lacking this role (name or ID)' },
      joined_after: dayField('Joined on or after'),
      joined_before: dayField('Joined before'),
      account_created_after: dayField('Discord account made on or after'),
      boosting: { type: 'boolean', description: 'Only server boosters (false: only the others)' },
      bots: { type: 'boolean', description: 'true: only bots; false: only people' },
      sort: { type: 'string', enum: memberSorts },
      limit: { type: 'integer', description: `Members listed, up to ${aiChat.lookups.maxRows}` },
    },
  ),
  tool(
    'member_info',
    'One member of this server: names, ID, roles, when they joined, account age, boosting.',
    { member: memberField },
  ),
  tool('list_roles', 'The roles of this server, highest first, with how many members have each.', {
    query: { type: 'string', description: 'Part of a role name' },
  }),
  tool('list_channels', 'The channels of this server with their category and topic.', {
    query: { type: 'string', description: 'Part of a channel name, category or topic' },
  }),
  tool(
    'player_stats',
    "One member's coins, daily streak and game results with this bot (gamba spins, coinflips, dice).",
    { member: memberField },
  ),
  tool(
    'leaderboard',
    "A page of ten from this bot's leaderboards in this server.",
    {
      board: { type: 'string', enum: leaderboardCategories },
      page: { type: 'integer', description: 'From 1' },
    },
    ['board'],
  ),
];

/** A name as data: one line, short, never blank. */
const label = (value: string, maxGraphemes = 60) => cleanDisplayName(value, { maxGraphemes });
const lower = (value: string) => value.normalize('NFKC').toLowerCase();

/** A date the model can quote without doing the arithmetic itself. */
function date(at: number | null, now: number): string | undefined {
  if (at === null) return undefined;
  const days = Math.floor((now - at) / 86_400_000);
  const ago = days <= 0 ? 'today' : days === 1 ? '1 day ago' : `${days} days ago`;
  return `${new Date(at).toISOString().slice(0, 16).replace('T', ' ')} UTC (${ago})`;
}

const shownName = (m: RosterMember) => label(m.nickname ?? m.globalName ?? m.username);
const namesOf = (m: RosterMember) =>
  [m.nickname, m.globalName, m.username].filter((n): n is string => n !== null).map(lower);

const memberRow = (m: RosterMember, now: number) => ({
  id: m.id,
  name: shownName(m),
  username: m.username,
  ...(m.bot ? { bot: true } : {}),
  joined: date(m.joinedAt, now),
  account_created: date(m.createdAt, now),
  ...(m.boostingSince === null ? {} : { boosting_since: date(m.boostingSince, now) }),
});

async function members(guild: Guild) {
  try {
    return await roster(guild);
  } catch {
    throw new LookupError('The member list could not be read right now.');
  }
}

const incomplete = `Only the first ${aiChat.lookups.rosterPages * 1000} members were searched: the server has more.`;

/** The rows that fit the size of one result, and how many there were. */
function fitRows<T>(rows: readonly T[], maxRows: number): { total: number; shown: T[] } {
  const shown: T[] = [];
  let chars = 0;
  for (const row of rows.slice(0, maxRows)) {
    chars += JSON.stringify(row).length + 1;
    if (chars > aiChat.lookups.maxResultChars) break;
    shown.push(row);
  }
  return { total: rows.length, shown };
}

/** The one item a name means: an exact match first, then the only partial one. */
function pick<T>(
  items: readonly T[],
  wanted: string,
  names: (item: T) => string[],
  describe: (item: T) => string,
  what: string,
): T {
  const needle = lower(wanted.replace(/^@/, ''));
  const exact = items.filter((item) => names(item).includes(needle));
  const found =
    exact.length > 0 ? exact : items.filter((item) => names(item).some((n) => n.includes(needle)));
  const [first] = found;
  if (first === undefined) throw new LookupError(`No ${what} matches "${label(wanted)}".`);
  if (found.length > 1) {
    const some = found.slice(0, 10).map(describe).join('; ');
    throw new LookupError(
      `${found.length} ${what}s match "${label(wanted)}", ask which one or use an ID: ${some}`,
    );
  }
  return first;
}

function findRole(guild: Guild, wanted: string): Role {
  const id = /^(?:<@&)?(\d{15,21})>?$/.exec(wanted)?.[1];
  const byId = id === undefined ? undefined : guild.roles.cache.get(id);
  if (byId) return byId;
  return pick(
    [...guild.roles.cache.values()].filter((role) => role.id !== guild.id),
    wanted,
    (role) => [lower(role.name)],
    (role) => `${label(role.name)} (${role.id})`,
    'role',
  );
}

async function findMember({ guild, askerId }: LookupScope, wanted?: string): Promise<RosterMember> {
  const id = wanted === undefined ? askerId : /^(?:<@!?)?(\d{15,21})>?$/.exec(wanted)?.[1];
  if (id !== undefined) {
    try {
      return fromMember(await guild.members.fetch({ user: id, cache: false }));
    } catch {
      throw new LookupError(`User ${id} is not a member of this server (or could not be read).`);
    }
  }
  const name = wanted as string;
  const { members: list, complete } = await members(guild);
  const describe = (m: RosterMember) => `${shownName(m)} (${m.username}, ${m.id})`;
  try {
    return pick(list, name, namesOf, describe, 'member');
  } catch (error) {
    if (complete) throw error;
    // Past what is paged, Discord's own search (by the start of a name) still finds people.
    const found = await guild.members
      .search({ query: name.replace(/^@/, ''), limit: 10, cache: false })
      .catch(() => undefined);
    if (!found?.size) throw error;
    return pick([...found.values()].map(fromMember), name, namesOf, describe, 'member');
  }
}

async function serverInfo({ guild, now }: LookupScope) {
  const owner = await guild.members
    .fetch({ user: guild.ownerId, cache: false })
    .then((member) => shownName(fromMember(member)))
    .catch(() => undefined);
  return {
    name: label(guild.name, 100),
    id: guild.id,
    description: guild.description ? label(guild.description, 300) : undefined,
    owner: { id: guild.ownerId, name: owner },
    created: date(guild.createdTimestamp, now),
    members: guild.memberCount,
    boosts: guild.premiumSubscriptionCount ?? 0,
    boost_level: guild.premiumTier,
    // Without @everyone.
    roles: guild.roles.cache.size - 1,
    emojis: guild.emojis.cache.size,
    stickers: guild.stickers.cache.size,
  };
}

const joined = (m: RosterMember, unknown: number) => m.joinedAt ?? unknown;
const memberOrder: Record<
  (typeof memberSorts)[number],
  (a: RosterMember, b: RosterMember) => number
> = {
  // The raw names: cleaning them here would run for every comparison of thousands of members.
  name: (a, b) =>
    collator.compare(
      a.nickname ?? a.globalName ?? a.username,
      b.nickname ?? b.globalName ?? b.username,
    ),
  // An unknown join date sorts last either way.
  newest_join: (a, b) => joined(b, 0) - joined(a, 0),
  oldest_join: (a, b) => joined(a, Number.MAX_SAFE_INTEGER) - joined(b, Number.MAX_SAFE_INTEGER),
  newest_account: (a, b) => b.createdAt - a.createdAt,
  oldest_account: (a, b) => a.createdAt - b.createdAt,
};
const collator = new Intl.Collator('en', { sensitivity: 'base', numeric: true });

async function findMembers({ guild, now }: LookupScope, args: z.infer<typeof findArgs>) {
  const role = args.role === undefined ? undefined : findRole(guild, args.role);
  const without = args.without_role === undefined ? undefined : findRole(guild, args.without_role);
  const name = args.name === undefined ? undefined : lower(args.name.replace(/^@/, ''));
  // Everyone has @everyone, though Discord never lists it on a member.
  const has = (m: RosterMember, { id }: Role) => id === guild.id || m.roleIds.includes(id);
  const { members: list, complete } = await members(guild);
  const matches = list.filter(
    (m) =>
      (name === undefined || namesOf(m).some((n) => n.includes(name))) &&
      (role === undefined || has(m, role)) &&
      (without === undefined || !has(m, without)) &&
      (args.joined_after === undefined || (m.joinedAt ?? 0) >= args.joined_after) &&
      (args.joined_before === undefined ||
        (m.joinedAt !== null && m.joinedAt < args.joined_before)) &&
      (args.account_created_after === undefined || m.createdAt >= args.account_created_after) &&
      (args.boosting === undefined || (m.boostingSince !== null) === args.boosting) &&
      (args.bots === undefined || m.bot === args.bots),
  );
  matches.sort(memberOrder[args.sort ?? 'newest_join']);
  const limit = Math.min(args.limit ?? 10, aiChat.lookups.maxRows);
  const { shown } = fitRows(
    matches.slice(0, limit).map((m) => memberRow(m, now)),
    limit,
  );
  return {
    ...(role ? { role: label(role.name) } : {}),
    total_matches: matches.length,
    shown: shown.length,
    members: shown,
    ...(complete ? {} : { note: incomplete }),
  };
}

async function memberInfo(scope: LookupScope, wanted?: string) {
  const { guild, now } = scope;
  const m = await findMember(scope, wanted);
  const roles = m.roleIds
    .map((id) => guild.roles.cache.get(id))
    .filter((role): role is Role => role !== undefined)
    .sort((a, b) => b.position - a.position)
    .map((role) => label(role.name));
  return {
    ...memberRow(m, now),
    ...(m.nickname === null ? {} : { nickname: label(m.nickname) }),
    ...(m.globalName === null ? {} : { display_name: label(m.globalName) }),
    ...(m.id === guild.ownerId ? { server_owner: true } : {}),
    roles_highest_first: fitRows(roles, roles.length).shown,
  };
}

async function listRoles({ guild }: LookupScope, query?: string) {
  const counts = new Map<string, number>();
  const list = await roster(guild).catch(() => undefined);
  for (const m of list?.members ?? []) {
    for (const id of m.roleIds) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  const needle = query === undefined ? undefined : lower(query.replace(/^@/, ''));
  const rows = [...guild.roles.cache.values()]
    .filter(
      (role) => role.id !== guild.id && (needle === undefined || lower(role.name).includes(needle)),
    )
    .sort((a, b) => b.position - a.position)
    .map((role) => ({
      id: role.id,
      name: label(role.name, 100),
      ...(list ? { members: counts.get(role.id) ?? 0 } : {}),
      ...(role.hexColor === '#000000' ? {} : { color: role.hexColor }),
      ...(role.managed ? { managed_by_integration: true } : {}),
    }));
  const { total, shown } = fitRows(rows, aiChat.lookups.maxListRows);
  return {
    total,
    shown: shown.length,
    roles: shown,
    ...(list?.complete === false ? { note: `Member counts: ${incomplete}` } : {}),
  };
}

const view = PermissionFlagsBits.ViewChannel;

/** The overwrites that allow or deny View Channel, @everyone's left out. */
function viewOverwrites(channel: GuildBasedChannel, effect: 'allow' | 'deny') {
  if (!('permissionOverwrites' in channel)) return undefined;
  return [...channel.permissionOverwrites.cache.values()].filter(
    (overwrite) => overwrite.id !== channel.guild.id && overwrite[effect].has(view),
  );
}

/**
 * Whether nobody who reads `here` is shut out of `target` by an overwrite that denies them View
 * Channel. The same role or member must be denied in `here` too. A denied role can still be let in
 * there by another role, so every role that `here` lets in must be let into `target` as well.
 */
function deniesNoReader(target: GuildBasedChannel, here: GuildBasedChannel): boolean {
  const denied = viewOverwrites(target, 'deny');
  if (denied?.length === 0) return true;
  const deniedHere = new Set(viewOverwrites(here, 'deny')?.map(({ id }) => id));
  if (!denied?.every(({ id }) => deniedHere.has(id))) return false;
  if (denied.every(({ type }) => type === OverwriteType.Member)) return true;
  const letIn = new Set(viewOverwrites(target, 'allow')?.map(({ id }) => id));
  return (viewOverwrites(here, 'allow') ?? []).every(
    ({ id, type }) => type === OverwriteType.Member || letIn.has(id),
  );
}

/**
 * Whether naming `target` in an answer posted in `here` tells nobody about a channel they cannot
 * see: the asker can view it, and so can everyone let into `here` (each role that opens it, and
 * each member an overwrite adds). An administrator's own reach is not counted as the role's.
 * Anything unknown counts as no.
 */
export function mayNameChannel(
  target: GuildBasedChannel,
  here: GuildBasedChannel,
  asker: GuildMember,
): boolean {
  if (!target.permissionsFor(asker)?.has(view)) return false;
  if (target.id === here.id) return true;
  const added = viewOverwrites(here, 'allow')?.filter(({ type }) => type === OverwriteType.Member);
  if (!added) return false;
  const { guild } = target;
  // A member let into `here` by name is checked as that member, whatever roles they have.
  for (const { id } of added) {
    const reader = guild.members.cache.get(id);
    if (reader?.user.bot) continue;
    const seen = reader
      ? target.permissionsFor(reader)?.has(view)
      : // Not at hand: only a channel open to everyone, with nobody shut out, is safe.
        target.permissionsFor(guild.roles.everyone, false)?.has(view) &&
        viewOverwrites(target, 'deny')?.length === 0;
    if (!seen) return false;
  }
  if (!deniesNoReader(target, here)) return false;
  // Open to everyone, and the denies are settled above.
  if (target.permissionsFor(guild.roles.everyone, false)?.has(view)) return true;
  if (here.permissionsFor(guild.roles.everyone, false)?.has(view)) return false;
  for (const role of guild.roles.cache.values()) {
    if (
      here.permissionsFor(role, false)?.has(view) &&
      !target.permissionsFor(role, false)?.has(view)
    ) {
      return false;
    }
  }
  return true;
}
const channelKinds: Partial<Record<ChannelType, string>> = {
  [ChannelType.GuildText]: 'text',
  [ChannelType.GuildAnnouncement]: 'announcements',
  [ChannelType.GuildVoice]: 'voice',
  [ChannelType.GuildStageVoice]: 'stage',
  [ChannelType.GuildForum]: 'forum',
  [ChannelType.GuildMedia]: 'media',
};

async function listChannels(scope: LookupScope, query?: string) {
  const { db, guild, channelId, askerId } = scope;
  const here = guild.channels.cache.get(channelId);
  const asker = await guild.members.fetch(askerId).catch(() => undefined);
  if (!here || !asker) throw new LookupError('The channels could not be read right now.');
  const needle = query === undefined ? undefined : lower(query.replace(/^#/, ''));
  const rows = [...guild.channels.cache.values()]
    .filter(
      (channel) =>
        // Threads and categories are left out: a category is named on its channels.
        channelKinds[channel.type] !== undefined &&
        !isHoneypotChannel(db, guild.id, channel.id) &&
        mayNameChannel(channel, here, asker),
    )
    .map((channel) => {
      const topic = 'topic' in channel ? channel.topic : null;
      return {
        // Channels in the order Discord shows them: by category, then by place in it.
        order: [
          channel.parent
            ? 1 + ('rawPosition' in channel.parent ? channel.parent.rawPosition : 0)
            : 0,
          'rawPosition' in channel ? channel.rawPosition : 0,
        ] as const,
        row: {
          id: channel.id,
          name: label(channel.name, 100),
          type: channelKinds[channel.type],
          ...(channel.parent ? { category: label(channel.parent.name, 100) } : {}),
          ...(topic ? { topic: label(topic, aiChat.lookups.maxTopicChars) } : {}),
        },
      };
    })
    .filter(
      ({ row }) =>
        needle === undefined ||
        [row.name, row.category, row.topic].some((t) => t && lower(t).includes(needle)),
    )
    .sort((a, b) => a.order[0] - b.order[0] || a.order[1] - b.order[1])
    .map(({ row }) => row);
  const { total, shown } = fitRows(rows, aiChat.lookups.maxListRows);
  return {
    total,
    shown: shown.length,
    channels: shown,
    note: 'Only channels that everyone who can read this conversation can see are listed.',
  };
}

async function playerStats(scope: LookupScope, wanted?: string) {
  const m = await findMember(scope, wanted);
  const who = { id: m.id, name: shownName(m) };
  if (m.bot) return { ...who, note: 'Bots have no coins or game stats.' };
  const p = playerProfile(scope.db, scope.guild.id, m.id, scope.now);
  if (!p) return { ...who, note: 'Has not played or earned any coins here yet.' };
  return {
    ...who,
    coins: p.balance,
    coins_rank: p.rank,
    daily_streak: p.dailyStreak,
    gamba: {
      spins: p.spins,
      wins: p.wins,
      jackpots: p.jackpots,
      net: p.won - p.wagered,
      biggest_win: p.biggestWin,
    },
    coinflip: { flips: p.flips, wins: p.flipWins, net: p.flipWon - p.flipWagered },
    dice: { rolls: p.rolls, wins: p.rollWins, net: p.rollWon - p.rollWagered },
  };
}

function board({ db, guild, now }: LookupScope, args: z.infer<typeof boardArgs>) {
  const { rows, page, pageCount } = leaderboardPage(
    db,
    guild.id,
    args.board,
    (args.page ?? 1) - 1,
    now,
  );
  return {
    board: args.board,
    page: page + 1,
    pages: pageCount,
    rows: rows.map(({ rank, userId, value }) => {
      // Only a name already at hand: `<@ID>` shows it in Discord anyway.
      const member = guild.members.cache.get(userId);
      return {
        rank,
        id: userId,
        ...(member ? { name: shownName(fromMember(member)) } : {}),
        value,
      };
    }),
  };
}

function lookup(scope: LookupScope, name: string, args: unknown): unknown {
  switch (name) {
    case 'server_info':
      return serverInfo(scope);
    case 'find_members':
      return findMembers(scope, findArgs.parse(args));
    case 'member_info':
      return memberInfo(scope, memberArgs.parse(args).member);
    case 'list_roles':
      return listRoles(scope, queryArgs.parse(args).query);
    case 'list_channels':
      return listChannels(scope, queryArgs.parse(args).query);
    case 'player_stats':
      return playerStats(scope, memberArgs.parse(args).member);
    case 'leaderboard':
      return board(scope, boardArgs.parse(args));
    default:
      throw new LookupError('There is no such lookup.');
  }
}

/**
 * The result of one call as JSON text, which quotes every name in it. It never throws: a problem
 * the model can act on is told to it, anything else only as a failure (and logged by error name,
 * never with a name or an argument).
 */
async function runLookup(
  scope: LookupScope,
  call: ToolCall,
  logger: { warn(message: string): void },
): Promise<string> {
  try {
    let args: unknown;
    try {
      args = call.arguments.trim() === '' ? {} : JSON.parse(call.arguments);
    } catch {
      throw new LookupError('The arguments were not valid JSON.');
    }
    return JSON.stringify(await lookup(scope, call.name, args ?? {}));
  } catch (error) {
    if (error instanceof LookupError) return JSON.stringify({ error: error.message });
    if (error instanceof z.ZodError) {
      const [issue] = error.issues;
      return JSON.stringify({
        error: `Bad arguments: ${issue ? `${issue.path.join('.')}: ${issue.message}` : 'invalid'}`,
      });
    }
    logger.warn(
      `AI chat: a server lookup failed (${error instanceof Error ? error.name : 'error'})`,
    );
    return JSON.stringify({ error: 'That could not be looked up right now.' });
  }
}

/** Runs the calls of one model turn; the round goes back to the model with the next call. */
export async function runLookups(
  scope: LookupScope,
  calls: readonly ToolCall[],
  logger: { warn(message: string): void },
): Promise<ToolRound> {
  const kept = calls.slice(0, aiChat.lookups.maxCalls);
  const results = await Promise.all(kept.map((call) => runLookup(scope, call, logger)));
  return kept.map((call, index) => ({ call, result: results[index] as string }));
}
