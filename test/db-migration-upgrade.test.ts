import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { configureConnection } from '../src/db/index.js';
import { copyMigrations, readJournal, realMigrations } from './support/migrations.js';

/**
 * Every other test migrates an empty database, where a migration that cannot handle existing rows
 * passes. Production has rows. Here each migration after `baseline` runs on tables that hold some.
 */
const baseline = '0053_coins-board-index';

/**
 * Tables a migration drops, renames or removes rows from on purpose, as `<migration> <table>`,
 * with the reason. A rebuilt table (`__new_...`) keeps its rows and does not belong here.
 */
const removedOnPurpose: Record<string, string> = {};

/** Values for columns the made-up ones do not suit (a CHECK on a list, say), by `table.column`. */
const seedValues: Record<string, (row: number) => unknown> = {};

type Column = { name: string; type: string; notnull: number; pk: number };
type ForeignKey = { from: string; to: string | null };

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'tincazz-upgrade-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const reason = (error: unknown): string => {
  if (!(error instanceof Error)) return String(error);
  return error.cause ? `${error.message} (${reason(error.cause)})` : error.message;
};

function tablesOf(client: Database.Database): string[] {
  return client
    .prepare(
      "select name from sqlite_master where type = 'table' and name not like 'sqlite\\_%' escape '\\' and name not like '\\_\\_%' escape '\\'",
    )
    .pluck()
    .all() as string[];
}

const countRows = (client: Database.Database, table: string) =>
  client.prepare(`select count(*) from "${table}"`).pluck().get() as number;

/** Two rows: one with every column filled, one with NULL wherever the schema allows it. */
function seed(client: Database.Database, table: string): void {
  const columns = client.prepare(`pragma table_info("${table}")`).all() as Column[];
  const keys = client.prepare(`pragma foreign_key_list("${table}")`).all() as ForeignKey[];
  const insert = client.prepare(
    `insert into "${table}" (${columns.map((c) => `"${c.name}"`).join(', ')}) values (${columns.map(() => '?').join(', ')})`,
  );
  // Rows may refer to a table seeded after this one: the check after the migration looks at both.
  client.pragma('foreign_keys = OFF');
  try {
    for (const row of [1, 2]) {
      insert.run(
        ...columns.map((column) => {
          const own = seedValues[`${table}.${column.name}`];
          if (own) return own(row);
          if (row === 2 && !column.notnull && !column.pk) return null;
          if (column.type.toUpperCase().startsWith('INT')) return row;
          // The value follows from the name and the row, so a foreign key meets its parent's.
          const name = keys.find((key) => key.from === column.name)?.to ?? column.name;
          return `${name}-${row}`;
        }),
      );
    }
  } catch (error) {
    throw new Error(
      `Could not seed ${table}: ${reason(error)}. Give its columns valid values in seedValues of test/db-migration-upgrade.test.ts.`,
    );
  } finally {
    client.pragma('foreign_keys = ON');
  }
}

/** Applies the migrations of `source` after `from` one by one to a database with rows. */
function upgradeWithRows(source: string, from = baseline): string[] {
  const { entries } = readJournal(source);
  const start = entries.findIndex(({ tag }) => tag === from) + 1;
  if (start === 0) throw new Error(`No migration is called ${from}`);
  const client = new Database(':memory:');
  try {
    configureConnection(client);
    const apply = (count: number) =>
      migrate(drizzle({ client }), {
        migrationsFolder: copyMigrations(join(dir, `first-${count}`), count, source),
      });
    apply(start);
    for (const table of tablesOf(client)) seed(client, table);

    for (let count = start + 1; count <= entries.length; count++) {
      const tag = entries[count - 1]?.tag as string;
      const before = new Map(tablesOf(client).map((table) => [table, countRows(client, table)]));
      try {
        apply(count);
      } catch (error) {
        throw new Error(
          `Migration ${tag} fails on a database that has rows, so the bot would not start after the deploy: ${reason(error)}. A new NOT NULL column needs a default (.default(...) in src/db/schema.ts), and a column that becomes NOT NULL needs its NULLs filled first.`,
        );
      }
      const after = new Set(tablesOf(client));
      const lost = [...before]
        .filter(([table, rows]) => !after.has(table) || countRows(client, table) < rows)
        .map(([table]) => table)
        .filter((table) => !(`${tag} ${table}` in removedOnPurpose));
      if (lost.length > 0) {
        throw new Error(
          `Migration ${tag} loses the rows of ${lost.join(', ')}. If that is meant, list "${tag} ${lost[0]}" with its reason in removedOnPurpose of test/db-migration-upgrade.test.ts.`,
        );
      }
      const broken = client.pragma('foreign_key_check') as unknown[];
      const integrity = client.pragma('integrity_check', { simple: true });
      if (broken.length > 0 || integrity !== 'ok') {
        throw new Error(
          `Migration ${tag} leaves a damaged database: integrity ${String(integrity)}, broken foreign keys ${JSON.stringify(broken)}`,
        );
      }
      for (const table of after) if (!before.has(table)) seed(client, table);
    }
    return tablesOf(client);
  } finally {
    client.close();
  }
}

describe('migrations on a database with rows', () => {
  it('applies every migration since the baseline without losing a row', () => {
    expect(upgradeWithRows(realMigrations).length).toBeGreaterThan(30);
  });

  it('names only migrations that exist among the deliberate losses', () => {
    const tags = readJournal().entries.map(({ tag }) => tag);
    for (const entry of Object.keys(removedOnPurpose)) expect(tags).toContain(entry.split(' ')[0]);
  });
});

/** What the check is for, shown on made-up migrations added after the baseline. */
describe('the check itself', () => {
  function withMigrations(...added: { tag: string; sql: string }[]): string {
    const folder = join(dir, 'source');
    cpSync(realMigrations, folder, { recursive: true });
    const journal = readJournal();
    const kept = journal.entries.slice(
      0,
      journal.entries.findIndex(({ tag }) => tag === baseline) + 1,
    );
    const last = kept.at(-1) as (typeof kept)[number];
    const entries = [
      ...kept,
      ...added.map(({ tag }, n) => ({
        ...last,
        idx: last.idx + n + 1,
        when: last.when + n + 1,
        tag,
      })),
    ];
    writeFileSync(join(folder, 'meta', '_journal.json'), JSON.stringify({ ...journal, entries }));
    for (const { tag, sql } of added) writeFileSync(join(folder, `${tag}.sql`), sql);
    return folder;
  }

  it('refuses a NOT NULL column without a default, naming the migration and the fix', () => {
    const source = withMigrations({
      tag: '9001_bad',
      sql: 'ALTER TABLE `wallets` ADD `mood` text NOT NULL;',
    });
    expect(() => upgradeWithRows(source)).toThrow(
      /Migration 9001_bad fails .*NOT NULL column needs a default/s,
    );
  });

  it('accepts the same column with a default', () => {
    const source = withMigrations({
      tag: '9001_good',
      sql: "ALTER TABLE `wallets` ADD `mood` text DEFAULT 'ok' NOT NULL;",
    });
    expect(upgradeWithRows(source)).toContain('wallets');
  });

  it('seeds the tables a migration adds before the next one runs', () => {
    const source = withMigrations(
      { tag: '9001_table', sql: 'CREATE TABLE `pets` (`id` integer PRIMARY KEY NOT NULL);' },
      { tag: '9002_column', sql: 'ALTER TABLE `pets` ADD `name` text NOT NULL;' },
    );
    expect(() => upgradeWithRows(source)).toThrow(/Migration 9002_column fails/);
  });

  it('refuses a column made NOT NULL while rows hold NULL', () => {
    const source = withMigrations({
      tag: '9001_strict',
      sql: [
        'CREATE TABLE `__new_pots` (`guild_id` text PRIMARY KEY NOT NULL, `amount` integer NOT NULL, `last_winner_id` text NOT NULL, `last_won_at` integer);',
        'INSERT INTO `__new_pots` SELECT `guild_id`, `amount`, `last_winner_id`, `last_won_at` FROM `pots`;',
        'DROP TABLE `pots`;',
        'ALTER TABLE `__new_pots` RENAME TO `pots`;',
      ].join('--> statement-breakpoint\n'),
    });
    expect(() => upgradeWithRows(source)).toThrow(/Migration 9001_strict fails/);
  });

  it('refuses a migration that drops a table or deletes rows', () => {
    const dropped = withMigrations({ tag: '9001_drop', sql: 'DROP TABLE `pots`;' });
    expect(() => upgradeWithRows(dropped)).toThrow(/9001_drop loses the rows of pots/);
    const deleted = withMigrations({
      tag: '9001_delete',
      sql: 'DELETE FROM `ledger` WHERE `note` IS NULL;',
    });
    expect(() => upgradeWithRows(deleted)).toThrow(/9001_delete loses the rows of ledger/);
  });

  it('refuses a rebuilt parent table that takes its child rows along', () => {
    // Drizzle's own `PRAGMA foreign_keys=OFF` does nothing inside the migrator's transaction.
    const source = withMigrations(
      {
        tag: '9001_tables',
        sql: 'CREATE TABLE `owners` (`owner_id` text PRIMARY KEY NOT NULL);--> statement-breakpoint\nCREATE TABLE `pets` (`id` integer PRIMARY KEY NOT NULL, `keeper` text NOT NULL REFERENCES `owners`(`owner_id`) ON DELETE cascade);',
      },
      {
        tag: '9002_rebuild',
        sql: [
          'PRAGMA foreign_keys=OFF;',
          'CREATE TABLE `__new_owners` (`owner_id` text PRIMARY KEY NOT NULL, `name` text);',
          'INSERT INTO `__new_owners` (`owner_id`) SELECT `owner_id` FROM `owners`;',
          'DROP TABLE `owners`;',
          'ALTER TABLE `__new_owners` RENAME TO `owners`;',
          'PRAGMA foreign_keys=ON;',
        ].join('--> statement-breakpoint\n'),
      },
    );
    expect(() => upgradeWithRows(source)).toThrow(/9002_rebuild loses the rows of pets/);
  });
});
