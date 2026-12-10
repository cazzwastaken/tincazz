import { container } from '@sapphire/framework';
import { type Client, Events } from 'discord.js';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import { openDatabase } from '../src/db/index.js';
import { departedGuilds, jobRuns, pendingCoinflipChallenges, wallets } from '../src/db/schema.js';
import {
  clearCachedMarks,
  createGuildCleanupJob,
  guildCleanup,
  knownGuildIds,
  markGuildDeparted,
  markGuildPresent,
  purgeGuild,
} from '../src/features/guilds/index.js';
import { testEnv } from './support/env.js';

const day = 86_400_000;
const start = 1_000 * day;
let warn: ReturnType<typeof vi.fn>;
let info: ReturnType<typeof vi.fn>;

beforeEach(() => {
  container.db = openDatabase(':memory:');
  warn = vi.fn();
  info = vi.fn();
  container.logger = { warn, info, error: vi.fn() } as unknown as typeof container.logger;
});

function seedWallet(guildId: string, userId = '1') {
  container.db.insert(wallets).values({ guildId, userId, balance: 10, createdAt: 0 }).run();
}

const walletGuilds = () =>
  container.db
    .select()
    .from(wallets)
    .all()
    .map((w) => w.guildId)
    .sort();

const marks = () =>
  Object.fromEntries(
    container.db
      .select()
      .from(departedGuilds)
      .all()
      .map((row) => [row.guildId, row.departedAt]),
  );

const apiError = (code: number) => Object.assign(new Error(`api ${code}`), { code });

/**
 * A client whose guild cache holds `ids`; `unavailable` ones are outage stubs. A REST fetch of a
 * guild answers Unknown Guild unless `fetch` says otherwise.
 */
function client(
  ids: string[],
  unavailable: string[] = [],
  fetch: (id: string) => Promise<unknown> = async () => {
    throw apiError(10004);
  },
): Client<true> & { guilds: { fetch: ReturnType<typeof vi.fn> } } {
  const cache = new Map(
    [...ids, ...unavailable].map((id) => [id, { id, available: !unavailable.includes(id) }]),
  );
  return {
    guilds: {
      cache,
      fetch: vi.fn(async (options: { guild: string; force: boolean }) => {
        expect(options.force).toBe(true);
        return fetch(options.guild);
      }),
    },
  } as never;
}

const run = (c: Client<true>, now: number) => createGuildCleanupJob().run(c, now);

describe('marks', () => {
  it('keeps the first departure time', () => {
    markGuildDeparted(container.db, 'a', 5);
    markGuildDeparted(container.db, 'a', 9);
    expect(marks()).toEqual({ a: 5 });
    markGuildPresent(container.db, 'a');
    expect(marks()).toEqual({});
  });

  it('lists guilds that have data, without nulls or repeats', () => {
    seedWallet('a', '1');
    seedWallet('a', '2');
    seedWallet('b');
    container.db
      .insert(pendingCoinflipChallenges)
      .values({
        messageId: 'm',
        guildId: null,
        channelId: 'c',
        challengerId: 'u',
        bet: 1,
        side: 'heads',
        expiresAt: 0,
      })
      .run();
    expect(knownGuildIds(container.db).sort()).toEqual(['a', 'b']);
  });
});

describe('listeners', () => {
  let bot: ReturnType<typeof createClient>;
  beforeAll(async () => {
    bot = createClient(testEnv);
    await bot.stores.load();
  });

  it('marks a guild the bot leaves without deleting anything', () => {
    seedWallet('a');
    vi.spyOn(Date, 'now').mockReturnValue(start);
    try {
      bot.emit(Events.GuildDelete, { id: 'a' } as never);
    } finally {
      vi.restoreAllMocks();
    }
    expect(marks()).toEqual({ a: start });
    expect(walletGuilds()).toEqual(['a']);
  });

  it('clears the mark when the bot is added back', () => {
    markGuildDeparted(container.db, 'a', start);
    bot.emit(Events.GuildCreate, { id: 'a' } as never);
    expect(marks()).toEqual({});
  });

  it('clears the mark when a guild becomes available (re-added while offline)', () => {
    markGuildDeparted(container.db, 'a', start);
    bot.emit(Events.GuildAvailable, { id: 'a' } as never);
    expect(marks()).toEqual({});
  });

  it('restarts the grace period on a live leave, over a stale mark', () => {
    markGuildDeparted(container.db, 'a', start);
    vi.spyOn(Date, 'now').mockReturnValue(start + 40 * day);
    try {
      bot.emit(Events.GuildDelete, { id: 'a' } as never);
    } finally {
      vi.restoreAllMocks();
    }
    expect(marks()).toEqual({ a: start + 40 * day });
  });
});

describe('clearCachedMarks', () => {
  it('clears the marks of every cached guild, unavailable ones included', () => {
    for (const id of ['a', 'b', 'c']) markGuildDeparted(container.db, id, start);
    clearCachedMarks(container.db, client(['a'], ['b']).guilds.cache);
    expect(marks()).toEqual({ c: start });
  });
});

describe('purgeGuild', () => {
  it('deletes the per-guild reconcile marker and the mark, nothing of other guilds', () => {
    seedWallet('a');
    seedWallet('b');
    markGuildDeparted(container.db, 'a', 1);
    markGuildDeparted(container.db, 'b', 1);
    container.db
      .insert(jobRuns)
      .values([
        { name: 'member-reconcile:a', lastRunAt: 1 },
        { name: 'member-reconcile:b', lastRunAt: 1 },
        { name: 'member-reconcile', lastRunAt: 1 },
      ])
      .run();
    purgeGuild(container.db, 'a');
    expect(walletGuilds()).toEqual(['b']);
    expect(marks()).toEqual({ b: 1 });
    expect(
      container.db
        .select()
        .from(jobRuns)
        .all()
        .map((r) => r.name)
        .sort(),
    ).toEqual(['member-reconcile', 'member-reconcile:b']);
  });

  it('removes every row with a guild_id from every table, for that guild only', () => {
    const sqlite = container.db.$client;
    const tables = sqlite
      .prepare(
        "select name from sqlite_master where type = 'table' and name not like 'sqlite\\_%' escape '\\' and name not like '\\_\\_%' escape '\\'",
      )
      .pluck()
      .all() as string[];
    type Column = { name: string; type: string; pk: number };
    const guildTables = tables.filter((table) =>
      (sqlite.prepare(`pragma table_info("${table}")`).all() as Column[]).some(
        (c) => c.name === 'guild_id',
      ),
    );
    expect(guildTables.length).toBeGreaterThan(10);
    expect(guildTables).toContain('departed_guilds');
    let n = 0;
    for (const table of guildTables) {
      const columns = sqlite.prepare(`pragma table_info("${table}")`).all() as Column[];
      for (const guild of ['a', 'b']) {
        const values = columns.map((c) => {
          if (c.name === 'guild_id') return guild;
          n++;
          if (c.type.toUpperCase().startsWith('INT')) return n;
          // Text columns with enums or JSON need valid values; anything else is a unique string.
          return `${guild}-${c.name}-${n}`;
        });
        const insert = sqlite.prepare(
          `insert into "${table}" (${columns.map((c) => `"${c.name}"`).join(', ')}) values (${columns.map(() => '?').join(', ')})`,
        );
        try {
          insert.run(...values);
        } catch (error) {
          throw new Error(`could not seed ${table}: ${String(error)}`);
        }
      }
    }
    purgeGuild(container.db, 'a');
    for (const table of guildTables) {
      const left = sqlite
        .prepare(`select distinct guild_id from "${table}"`)
        .pluck()
        .all() as string[];
      expect(left, `${table} keeps only guild b`).toEqual(['b']);
    }
  });
});

describe('guild cleanup job: REST confirmation', () => {
  const due = start + guildCleanup.graceMs;
  beforeEach(() => {
    seedWallet('a');
    seedWallet('b');
    markGuildDeparted(container.db, 'a', start);
  });

  it('keeps the data and clears the mark when the guild can still be fetched', async () => {
    const c = client(['b'], [], async (id) => ({ id }));
    expect(await run(c, due)).toBe(true);
    expect(c.guilds.fetch).toHaveBeenCalledWith({ guild: 'a', force: true });
    expect(marks()).toEqual({});
    expect(walletGuilds()).toEqual(['a', 'b']);
  });

  it.each([10004, 50001])('purges on API error %i', async (code) => {
    expect(
      await run(
        client(['b'], [], async () => {
          throw apiError(code);
        }),
        due,
      ),
    ).toBe(true);
    expect(walletGuilds()).toEqual(['b']);
  });

  it('keeps everything and retries later on any other error', async () => {
    for (const error of [apiError(0), apiError(500), new Error('network')]) {
      expect(
        await run(
          client(['b'], [], async () => {
            throw error;
          }),
          due,
        ),
      ).toBe(false);
      expect(marks()).toEqual({ a: start });
      expect(walletGuilds()).toEqual(['a', 'b']);
    }
    expect(warn).toHaveBeenCalled();
  });

  it('does not purge a guild that joined the cache during the fetch', async () => {
    const c = client(['b'], [], async () => {
      c.guilds.cache.set('a', { id: 'a', available: true } as never);
      throw apiError(10004);
    });
    await run(c, due);
    expect(walletGuilds()).toEqual(['a', 'b']);
  });

  it('does not purge a guild whose mark was cleared or restarted during the fetch', async () => {
    await run(
      client(['b'], [], async () => {
        markGuildPresent(container.db, 'a');
        throw apiError(10004);
      }),
      due,
    );
    expect(walletGuilds()).toEqual(['a', 'b']);
    markGuildDeparted(container.db, 'a', start);
    await run(
      client(['b'], [], async () => {
        markGuildDeparted(container.db, 'a', due, { restart: true });
        throw apiError(10004);
      }),
      due,
    );
    expect(walletGuilds()).toEqual(['a', 'b']);
    expect(marks()).toEqual({ a: due });
  });

  it('does not fetch guilds whose mark is not due', async () => {
    const c = client(['b']);
    await run(c, due - 1);
    expect(c.guilds.fetch).not.toHaveBeenCalled();
  });
});

describe('guild cleanup job', () => {
  it('is named guild-cleanup and runs daily', () => {
    expect(createGuildCleanupJob()).toMatchObject({ name: 'guild-cleanup', everyMs: day });
  });

  it('marks a missing guild, then purges it at the grace period and not a millisecond before', async () => {
    seedWallet('a');
    seedWallet('b');
    expect(await run(client(['b']), start)).toBe(true);
    expect(marks()).toEqual({ a: start });
    expect(walletGuilds()).toEqual(['a', 'b']);

    expect(await run(client(['b']), start + guildCleanup.graceMs - 1)).toBe(true);
    expect(walletGuilds()).toEqual(['a', 'b']);
    expect(marks()).toEqual({ a: start });

    expect(await run(client(['b']), start + guildCleanup.graceMs)).toBe(true);
    expect(walletGuilds()).toEqual(['b']);
    expect(marks()).toEqual({});
    expect(info).toHaveBeenCalledWith(expect.stringContaining('server a,'));
  });

  it('keeps the first mark from a leave, not the later job run', async () => {
    seedWallet('a');
    seedWallet('b');
    markGuildDeparted(container.db, 'a', start);
    await run(client(['b']), start + 5 * day);
    expect(marks()).toEqual({ a: start });
  });

  it('counts an unavailable guild (an outage) as present', async () => {
    seedWallet('a');
    seedWallet('b');
    markGuildDeparted(container.db, 'a', start);
    expect(await run(client(['b'], ['a']), start + 2 * guildCleanup.graceMs)).toBe(true);
    expect(marks()).toEqual({});
    expect(walletGuilds()).toEqual(['a', 'b']);
  });

  it('marks nothing on an empty cache at first, but still purges what a live removal marked', async () => {
    seedWallet('a');
    seedWallet('b');
    markGuildDeparted(container.db, 'a', start);
    expect(await run(client([]), start + guildCleanup.graceMs)).toBe(false);
    expect(marks()).toEqual({});
    expect(walletGuilds()).toEqual(['b']);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('marking none'));
  });

  it('drains everything after the bot was removed from every server while offline', async () => {
    seedWallet('a');
    seedWallet('b');
    expect(await run(client([]), start)).toBe(false);
    expect(marks()).toEqual({});
    // Still held back a day before the guard time, then let through.
    expect(await run(client([]), start + guildCleanup.guardMs - 1)).toBe(false);
    expect(marks()).toEqual({});
    expect(await run(client([]), start + guildCleanup.guardMs)).toBe(true);
    expect(marks()).toEqual({ a: start + guildCleanup.guardMs, b: start + guildCleanup.guardMs });
    const gone = start + guildCleanup.guardMs + guildCleanup.graceMs;
    expect(await run(client([]), gone)).toBe(true);
    expect(walletGuilds()).toEqual([]);
    expect(marks()).toEqual({});
    expect(container.db.select().from(jobRuns).all()).toEqual([]);
  });

  it('forgets a held-back run once the cache looks normal again', async () => {
    seedWallet('a');
    await run(client([]), start);
    await run(client(['a']), start + day);
    expect(container.db.select().from(jobRuns).all()).toEqual([]);
    // A new block starts its own clock.
    await run(client([]), start + 2 * day);
    expect(await run(client([]), start + 2 * day + guildCleanup.guardMs - 1)).toBe(false);
  });

  it('marks nothing when 4 of 5 guilds are missing', async () => {
    for (const id of ['a', 'b', 'c', 'd', 'e']) seedWallet(id);
    expect(await run(client(['e']), start)).toBe(false);
    expect(marks()).toEqual({});
    expect(warn).toHaveBeenCalled();
  });

  it('still purges old marks when it refuses to mark new ones', async () => {
    for (const id of ['a', 'b', 'c', 'd', 'e', 'f']) seedWallet(id);
    markGuildDeparted(container.db, 'f', start);
    await run(client(['e']), start + guildCleanup.graceMs);
    expect(marks()).toEqual({});
    expect(walletGuilds()).toEqual(['a', 'b', 'c', 'd', 'e']);
  });

  it.each([[['a']], [['a', 'b']], [['a', 'b', 'c']]])(
    'never marks every known guild in one sweep (%j)',
    async (ids) => {
      for (const id of ids) seedWallet(id);
      expect(await run(client(['x']), start)).toBe(false);
      expect(marks()).toEqual({});
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('marking none'));
    },
  );

  it('still purges old marks when every known guild is missing', async () => {
    seedWallet('a');
    markGuildDeparted(container.db, 'z', start);
    expect(await run(client(['x']), start + guildCleanup.graceMs)).toBe(false);
    expect(marks()).toEqual({});
    expect(walletGuilds()).toEqual(['a']);
  });

  it('marks nothing while it sees no guild with data, even if one is already marked', async () => {
    seedWallet('a');
    seedWallet('b');
    markGuildDeparted(container.db, 'a', start);
    expect(await run(client(['x']), start + 1)).toBe(false);
    expect(marks()).toEqual({ a: start });
    expect(await run(client(['x']), start + guildCleanup.graceMs)).toBe(true);
    // 'a' is purged, and the block has lasted long enough to mark 'b' too.
    expect(marks()).toEqual({ b: start + guildCleanup.graceMs });
    expect(walletGuilds()).toEqual(['b']);
  });

  it('takes the share of missing guilds over those not already marked', async () => {
    const ids = Array.from({ length: 30 }, (_, i) => `g${i}`);
    for (const id of ids) seedWallet(id);
    for (const id of ids.slice(0, 15)) markGuildDeparted(container.db, id, start);
    // 4 missing: under 20% of all 30, over 20% of the 15 unmarked.
    expect(await run(client(ids.slice(19)), start + 1)).toBe(false);
    expect(Object.keys(marks())).toHaveLength(15);
  });

  it('succeeds quietly when no guild has data', async () => {
    expect(await run(client(['x']), start)).toBe(true);
    expect(warn).not.toHaveBeenCalled();
  });

  it('marks 1 missing guild of 2', async () => {
    seedWallet('a');
    seedWallet('b');
    expect(await run(client(['b']), start)).toBe(true);
    expect(marks()).toEqual({ a: start });
  });

  it('marks up to safeMarks guilds however few are known', async () => {
    const ids = ['a', 'b', 'c', 'd'];
    for (const id of ids) seedWallet(id);
    expect(guildCleanup.safeMarks).toBe(3);
    expect(await run(client(['d']), start)).toBe(true);
    expect(Object.keys(marks()).sort()).toEqual(['a', 'b', 'c']);
  });

  it('clears, and does not purge, a marked guild that is back in the cache', async () => {
    seedWallet('a');
    seedWallet('b');
    markGuildDeparted(container.db, 'a', start);
    expect(await run(client(['a', 'b']), start + 2 * guildCleanup.graceMs)).toBe(true);
    expect(marks()).toEqual({});
    expect(walletGuilds()).toEqual(['a', 'b']);
  });

  it('purges a marked guild that has no data left but the mark', async () => {
    seedWallet('b');
    markGuildDeparted(container.db, 'a', start);
    expect(await run(client(['b']), start + guildCleanup.graceMs)).toBe(true);
    expect(marks()).toEqual({});
  });

  it('is safe to repeat', async () => {
    seedWallet('a');
    seedWallet('b');
    seedWallet('c');
    await run(client(['b', 'c']), start);
    await run(client(['b', 'c']), start);
    expect(marks()).toEqual({ a: start });
    const at = start + guildCleanup.graceMs;
    await run(client(['b', 'c']), at);
    await run(client(['b', 'c']), at);
    expect(walletGuilds()).toEqual(['b', 'c']);
    expect(marks()).toEqual({});
  });
});
