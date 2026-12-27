import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { container } from '@sapphire/framework';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { closeDatabase, openDatabase } from '../src/db/index.js';
import { watchRowChanges } from '../src/db/row-changes.js';
import {
  flips,
  giveaways,
  giveawayWinners,
  guildSettings,
  ledger,
  playerStats,
  pots,
  rolls,
  spins,
  wallets,
} from '../src/db/schema.js';
import { logChannelId, messageLogsMode, setLogChannel } from '../src/features/settings/store.js';
import { testDatabase } from './support/db.js';

describe('database', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'tincazz-db-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true });
  });

  it('is reachable from the Sapphire container', () => {
    container.db = openDatabase(':memory:');

    expect(container.db.select().from(pots).all()).toEqual([]);
  });

  it('applies migrations to a fresh in-memory database', () => {
    const db = openDatabase(':memory:');
    const tables = db.$client
      .prepare(
        "select name from sqlite_master where type = 'table' and name not like '\\_\\_%' escape '\\' and name != 'sqlite_sequence'",
      )
      .pluck()
      .all();

    expect(
      (tables as string[]).sort(),
      'The tables are not the ones listed here. For a table you added on purpose, add its name to this list (sorted), and check: a `guild_id` column is deleted with a departed server (src/features/guilds/AGENTS.md), a row per member with a departed member (src/features/members/AGENTS.md), a channel or role ID is cleared when it is deleted (src/features/settings/AGENTS.md), and docs/privacy.md says what is stored. For one you did not add, regenerate the migration after rebasing (src/db/AGENTS.md).',
    ).toEqual([
      'ai_chat_budget',
      'ai_chat_turns',
      'antinuke_quarantine_roles',
      'antinuke_quarantines',
      'antinuke_trusted',
      'departed_guilds',
      'flips',
      'giveaway_blocks',
      'giveaway_entries',
      'giveaway_roles',
      'giveaway_winners',
      'giveaways',
      'guild_ai_chat_channels',
      'guild_always_roles',
      'guild_auto_roles',
      'guild_game_channels',
      'guild_hall_allowed_channels',
      'guild_settings',
      'hall_of_fame_entries',
      'job_runs',
      'ledger',
      'moderation_appeals',
      'moderation_cases',
      'moderation_channel_locks',
      'moderation_escalation_rules',
      'moderation_temp_bans',
      'pending_coinflip_challenges',
      'pending_screenings',
      'player_stats',
      'pots',
      'reminders',
      'rolls',
      'social_actions',
      'spins',
      'ticket_categories',
      'ticket_panels',
      'ticket_questions',
      'ticket_staff_roles',
      'tickets',
      'wallets',
    ]);
  });

  it('round-trips a row through every table', () => {
    const db = openDatabase(':memory:');
    const wallet = {
      guildId: 'g',
      userId: 'u',
      balance: 100,
      dailyStreak: 0,
      lastDailyAt: null,
      lastBailoutAt: null,
      lastChatRewardAt: null,
      lastCollectAt: null,
      departedAt: null,
      createdAt: 1,
    };
    const entry = {
      id: 1,
      guildId: 'g',
      userId: 'u',
      delta: 100,
      balanceAfter: 100,
      reason: 'start' as const,
      ref: null,
      actorId: null,
      note: null,
      createdAt: 1,
    };
    const spin = {
      id: 1,
      guildId: 'g',
      userId: 'u',
      mode: 'free' as const,
      reels: 'a,b,c',
      result: 'none' as const,
      bet: 0,
      payout: 0,
      potWon: 0,
      createdAt: 1,
    };
    const stats = {
      guildId: 'g',
      userId: 'u',
      spins: 0,
      wins: 0,
      jackpots: 0,
      wagered: 0,
      won: 0,
      biggestWin: 0,
      bestOdds: 0,
      flips: 0,
      flipWins: 0,
      flipWagered: 0,
      flipWon: 0,
      botFlipWagered: 0,
      botFlipWon: 0,
      rolls: 0,
      rollWins: 0,
      rollWagered: 0,
      rollWon: 0,
    };
    const pot = { guildId: 'g', amount: 5, lastWinnerId: null, lastWonAt: null };

    db.insert(wallets).values({ guildId: 'g', userId: 'u', balance: 100, createdAt: 1 }).run();
    db.insert(ledger)
      .values({
        guildId: 'g',
        userId: 'u',
        delta: 100,
        balanceAfter: 100,
        reason: 'start',
        createdAt: 1,
      })
      .run();
    db.insert(spins)
      .values({
        guildId: 'g',
        userId: 'u',
        mode: 'free',
        reels: 'a,b,c',
        result: 'none',
        createdAt: 1,
      })
      .run();
    db.insert(playerStats).values({ guildId: 'g', userId: 'u' }).run();
    db.insert(pots).values({ guildId: 'g', amount: 5 }).run();

    expect(db.select().from(wallets).all()).toEqual([wallet]);
    expect(db.select().from(ledger).all()).toEqual([entry]);
    expect(db.select().from(spins).all()).toEqual([spin]);
    expect(db.select().from(playerStats).all()).toEqual([stats]);
    expect(db.select().from(pots).all()).toEqual([pot]);
  });

  it('rejects a negative balance', () => {
    const db = openDatabase(':memory:');
    db.insert(wallets).values({ guildId: 'g', userId: 'u', balance: 0, createdAt: 1 }).run();

    expect(() => db.update(wallets).set({ balance: -1 }).run()).toThrow(/CHECK constraint/);
  });

  it('enables WAL and foreign keys on file databases', () => {
    const db = openDatabase(join(dir, 'x.db'));

    expect(db.$client.pragma('journal_mode', { simple: true })).toBe('wal');
    expect(db.$client.pragma('foreign_keys', { simple: true })).toBe(1);
    closeDatabase(db);
  });

  it("gives tests a copy of a migrated database that matches openDatabase's", () => {
    const opened = openDatabase(':memory:');
    const copy = testDatabase();
    const shape = (db: typeof opened) => ({
      schema: db.$client.prepare('select type, name, sql from sqlite_master order by name').all(),
      migrations: db.$client.prepare('select hash, created_at from __drizzle_migrations').all(),
      pragmas: ['journal_mode', 'foreign_keys', 'busy_timeout', 'secure_delete', 'synchronous'].map(
        (name) => db.$client.pragma(name, { simple: true }),
      ),
    });
    expect(shape(copy)).toEqual(shape(opened));
    for (const db of [opened, copy]) {
      // Triggers and constraints work on a copy too, which the settings cache relies on.
      const seen: string[] = [];
      watchRowChanges(db, { name: 'test_pots', table: pots, keys: [pots.guildId] }, (guildId) =>
        seen.push(guildId),
      );
      db.insert(pots).values({ guildId: 'g', amount: 1 }).run();
      expect(seen).toEqual(['g']);
      expect(() => db.insert(pots).values({ guildId: 'g', amount: 2 }).run()).toThrow(/UNIQUE/);
    }
    // Each copy is its own database.
    copy.insert(wallets).values({ guildId: 'g', userId: 'u', balance: 1, createdAt: 1 }).run();
    expect(testDatabase().select().from(wallets).all()).toEqual([]);
    closeDatabase(copy);
    closeDatabase(opened);
  });

  it('creates missing parent directories', () => {
    const path = join(dir, 'nested', 'deeper', 'tincazz.db');
    closeDatabase(openDatabase(path));

    expect(existsSync(path)).toBe(true);
  });

  it('keeps data and does not re-run migrations on reopen', () => {
    const path = join(dir, 'tincazz.db');
    const first = openDatabase(path);
    first.insert(pots).values({ guildId: 'g', amount: 7 }).run();
    const migrationCount = first.$client.prepare('select count(*) from __drizzle_migrations');
    const applied = migrationCount.pluck().get();
    closeDatabase(first);

    const second = openDatabase(path);

    expect(second.select().from(pots).all()).toEqual([
      { guildId: 'g', amount: 7, lastWinnerId: null, lastWonAt: null },
    ]);
    expect(second.$client.prepare('select count(*) from __drizzle_migrations').pluck().get()).toBe(
      applied,
    );
    closeDatabase(second);
  });

  function copyMigrationsBefore(nextMigration: string) {
    const source = new URL('../drizzle/', import.meta.url);
    const legacy = join(dir, 'legacy');
    mkdirSync(join(legacy, 'meta'), { recursive: true });
    const journal = JSON.parse(readFileSync(new URL('meta/_journal.json', source), 'utf8')) as {
      entries: { tag: string }[];
    };
    const entries = journal.entries.slice(
      0,
      journal.entries.findIndex(({ tag }) => tag === nextMigration),
    );
    writeFileSync(join(legacy, 'meta', '_journal.json'), JSON.stringify({ ...journal, entries }));
    for (const { tag } of entries) {
      copyFileSync(new URL(`${tag}.sql`, source), join(legacy, `${tag}.sql`));
    }

    return legacy;
  }

  it('keeps existing game-channel allowlists restricted on upgrade', () => {
    const legacy = copyMigrationsBefore('0008_game_channels_restricted');
    const path = join(dir, 'legacy.db');
    const sqlite = new Database(path);
    try {
      migrate(drizzle(sqlite), { migrationsFolder: legacy });
      sqlite.exec(`
        INSERT INTO guild_settings (guild_id, mod_log_channel_id, updated_at)
        VALUES ('configured', 'logs', 10), ('unrestricted', NULL, 20);
        INSERT INTO guild_game_channels (guild_id, channel_id, created_at)
        VALUES ('configured', 'games', 30), ('channel-only', 'games', 40);
      `);
    } finally {
      sqlite.close();
    }
    const db = openDatabase(path);
    try {
      expect(db.select().from(guildSettings).all()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            guildId: 'configured',
            gameChannelsRestricted: true,
            modLogChannelId: 'logs',
            updatedAt: 10,
          }),
          expect.objectContaining({ guildId: 'channel-only', gameChannelsRestricted: true }),
          expect.objectContaining({ guildId: 'unrestricted', gameChannelsRestricted: false }),
        ]),
      );
    } finally {
      closeDatabase(db);
    }
  });

  it('preserves legacy routes, copies mod to an unset config route once and keeps message logs off on upgrade', () => {
    const path = join(dir, 'legacy.db');
    const sqlite = new Database(path);
    try {
      migrate(drizzle(sqlite), { migrationsFolder: copyMigrationsBefore('0022_moderation_suite') });
      sqlite.exec(`
        INSERT INTO guild_settings (guild_id, economy_log_channel_id, mod_log_channel_id, updated_at)
        VALUES ('2', 'economy', 'mod', 10), ('3', 'economy', NULL, 10);
      `);
      // A server that set its config route between the two migrations keeps it.
      migrate(drizzle(sqlite), {
        migrationsFolder: copyMigrationsBefore('0023_backfill_config_log'),
      });
      sqlite.exec(`
        INSERT INTO guild_settings (guild_id, mod_log_channel_id, config_log_channel_id, updated_at)
        VALUES ('4', 'mod', 'config', 10);
      `);
    } finally {
      sqlite.close();
    }
    const db = openDatabase(path);
    try {
      expect(logChannelId(db, '2', 'economy')).toBe('economy');
      expect(logChannelId(db, '2', 'mod')).toBe('mod');
      // Deliberate: the upgrade copies the mod route once, so settings changes keep a destination.
      expect(logChannelId(db, '2', 'config')).toBe('mod');
      expect(logChannelId(db, '3', 'config')).toBeUndefined();
      expect(logChannelId(db, '4', 'config')).toBe('config');
      expect(messageLogsMode(db, '2')).toBe('off');
      // At run time there is still no fallback: a cleared config route stays cleared.
      setLogChannel(db, '2', 'config', null, 20);
      expect(logChannelId(db, '2', 'config')).toBeUndefined();
    } finally {
      closeDatabase(db);
    }
  });

  it('upgrades existing giveaways and preserves deadlines and recorded winners', () => {
    const path = join(dir, 'legacy.db');
    const legacy = new Database(path);
    try {
      migrate(drizzle(legacy), {
        migrationsFolder: copyMigrationsBefore('0011_giveaway_publication'),
      });
      legacy.exec(`
        INSERT INTO giveaways (
          id, guild_id, channel_id, message_id, host_id, prize, ends_at, status,
          entry_count, winner_id, drawn_at, next_sync_at
        ) VALUES
          (1, 'guild', 'channel', 'open', 'host', 'Open prize', 100, 'open', 5, NULL, NULL, 85),
          (2, 'guild', 'channel', 'ended', 'host', 'Ended prize', 90, 'ended', 9, 'winner', 92, 92);
      `);
    } finally {
      legacy.close();
    }

    const db = openDatabase(path);
    try {
      expect(db.select().from(giveaways).all()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            messageId: 'open',
            status: 'open',
            endsAt: 100,
            entryCount: 5,
            nextSyncAt: 85,
            accessFailures: 0,
            durationMs: null,
            creationId: null,
            round: 0,
            legacyReactions: true,
          }),
          expect.objectContaining({
            messageId: 'ended',
            status: 'ended',
            endsAt: 90,
            entryCount: 9,
            drawnAt: 92,
            nextSyncAt: 92,
            accessFailures: 0,
            durationMs: null,
            creationId: null,
            round: 1,
            announcedRound: 1,
            legacyReactions: false,
          }),
        ]),
      );
      expect(db.select().from(giveawayWinners).all()).toEqual([
        {
          guildId: 'guild',
          giveawayId: 2,
          userId: 'winner',
          round: 1,
          state: 'won',
          drawnAt: 92,
          claimDeadline: null,
          claimedAt: null,
          replacedAt: null,
          dmAt: null,
        },
      ]);
    } finally {
      closeDatabase(db);
    }
  });

  it('moves giveaway winners to their own table and keeps running giveaways on schedule', () => {
    const path = join(dir, 'legacy.db');
    const legacy = new Database(path);
    try {
      migrate(drizzle(legacy), {
        migrationsFolder: copyMigrationsBefore('0049_giveaways-overhaul'),
      });
      legacy.exec(`
        INSERT INTO giveaways (
          id, guild_id, channel_id, message_id, creation_id, duration_ms, host_id, prize, ends_at,
          status, access_failures, entry_count, winner_id, drawn_at, next_sync_at
        ) VALUES
          (1, 'guild', 'channel', 'running', 'c1', 3600000, 'host', 'Running', 5000, 'open', 0, 3, NULL, NULL, 4000),
          (2, 'guild', 'channel', 'won', 'c2', 60000, 'host', 'Won', 900, 'ended', 0, 4, 'winner', 905, NULL),
          (3, 'guild', 'channel', 'empty', 'c3', 60000, 'host', 'Empty', 800, 'ended', 0, 0, NULL, 801, NULL),
          (4, 'guild', 'channel', NULL, 'c4', 60000, 'host', 'Posting', NULL, 'publishing', 0, NULL, NULL, NULL, 10),
          (1, 'other', 'channel', 'cancelled', 'c5', 60000, 'host', 'Off', 700, 'cancelled', 0, 2, NULL, NULL, NULL);
      `);
    } finally {
      legacy.close();
    }

    const db = openDatabase(path);
    try {
      const rows = db.select().from(giveaways).all();
      const byPrize = Object.fromEntries(rows.map((row) => [row.prize, row]));
      // The open one keeps its deadline and next sync, and imports its reactions once.
      expect(byPrize.Running).toMatchObject({
        status: 'open',
        endsAt: 5000,
        durationMs: 3_600_000,
        nextSyncAt: 4000,
        entryCount: 3,
        legacyReactions: true,
        round: 0,
        announcedRound: 0,
        kind: 'classic',
        winnerCount: 1,
      });
      expect(byPrize.Won).toMatchObject({ status: 'ended', round: 1, announcedRound: 1 });
      expect(byPrize.Empty).toMatchObject({ status: 'ended', round: 1, announcedRound: 1 });
      expect(byPrize.Posting).toMatchObject({
        status: 'publishing',
        legacyReactions: false,
        round: 0,
        nextSyncAt: 10,
      });
      expect(byPrize.Off).toMatchObject({ status: 'cancelled', legacyReactions: false, round: 0 });
      expect(db.select().from(giveawayWinners).all()).toEqual([
        expect.objectContaining({
          guildId: 'guild',
          giveawayId: 2,
          userId: 'winner',
          drawnAt: 905,
        }),
      ]);
    } finally {
      closeDatabase(db);
    }
  });

  it('stores a flip and rejects a second flip for the same message', () => {
    const db = openDatabase(':memory:');
    const row = {
      guildId: '2',
      mode: 'open' as const,
      challengerId: '1',
      opponentId: '3',
      bet: 100,
      challengerSide: 'heads' as const,
      resultSide: 'tails' as const,
      winnerId: '3',
      rake: 6,
      messageId: 'm1',
      createdAt: 1,
    };
    db.insert(flips).values(row).run();
    expect(() => db.insert(flips).values(row).run()).toThrow(/UNIQUE/);
    const bot = { ...row, mode: 'bot' as const, opponentId: null, messageId: null };
    db.insert(flips).values(bot).run();
    db.insert(flips).values(bot).run();
  });

  it('defaults the coinflip stats columns to zero', () => {
    const db = openDatabase(':memory:');
    db.insert(playerStats).values({ guildId: '2', userId: '1' }).run();
    expect(db.select().from(playerStats).get()).toMatchObject({
      flips: 0,
      flipWins: 0,
      flipWagered: 0,
      flipWon: 0,
    });
  });

  it('creates the settings, auto-role and job tables and wallets.departed_at', () => {
    const db = openDatabase(':memory:');
    const names = db.$client
      .prepare("select name from sqlite_master where type = 'table'")
      .pluck()
      .all();
    expect(names).toEqual(
      expect.arrayContaining(['guild_settings', 'guild_auto_roles', 'job_runs']),
    );
    const columns = db.$client.prepare('pragma table_info(wallets)').all() as { name: string }[];
    expect(columns.map((c) => c.name)).toContain('departed_at');
  });

  it('applies the dice migration: rolls, roll stats and the flips player indexes', () => {
    const db = openDatabase(':memory:');
    db.insert(playerStats).values({ guildId: '2', userId: '1' }).run();
    expect(db.select().from(playerStats).get()).toMatchObject({
      rolls: 0,
      rollWins: 0,
      rollWagered: 0,
      rollWon: 0,
    });
    const row = {
      guildId: '2',
      userId: '1',
      bet: 100,
      call: 'exact' as const,
      target: 12,
      die1: 6,
      die2: 6,
      won: 1,
      payout: 3_564,
      edge: 1,
      createdAt: 1,
    };
    db.insert(rolls).values(row).run();
    expect(db.select().from(rolls).all()).toEqual([{ id: 1, ...row }]);
    const indexes = db.$client
      .prepare("select name from sqlite_master where type = 'index'")
      .pluck()
      .all();
    expect(indexes).toEqual(
      expect.arrayContaining(['rolls_user_idx', 'flips_challenger_idx', 'flips_opponent_idx']),
    );
  });

  it('applies the guild departures migration: the marks table and the spins time index', () => {
    const db = openDatabase(':memory:');
    const columns = db.$client.prepare('pragma table_info(departed_guilds)').all() as {
      name: string;
      pk: number;
      notnull: number;
    }[];
    expect(columns.map(({ name, pk, notnull }) => ({ name, pk, notnull }))).toEqual([
      { name: 'guild_id', pk: 1, notnull: 1 },
      { name: 'departed_at', pk: 0, notnull: 1 },
    ]);
    const spinsIndex = db.$client
      .prepare("select sql from sqlite_master where type = 'index' and name = 'spins_created_idx'")
      .pluck()
      .get();
    expect(spinsIndex).toMatch(/on `spins` \(`created_at`\)/i);
  });

  it('applies the honeypot migration: honeypot columns with zero kicks', () => {
    const db = openDatabase(':memory:');
    db.insert(guildSettings).values({ guildId: '2', updatedAt: 1 }).run();
    expect(db.select().from(guildSettings).get()).toMatchObject({
      honeypotChannelId: null,
      honeypotMessageId: null,
      honeypotKicks: 0,
    });
  });
});
