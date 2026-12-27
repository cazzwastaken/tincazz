import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  backupDatabase,
  backupDir,
  pendingMigrations,
  pruneSnapshots,
  snapshotDatabase,
} from '../src/db/backup.js';
import { closeDatabase, compactDatabase, compactFreeShare, openDatabase } from '../src/db/index.js';
import { testDatabase } from './support/db.js';

const realMigrations = join(import.meta.dirname, '..', 'drizzle');
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'tincazz-backup-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function readJournal(): { entries: { tag: string }[] } {
  return JSON.parse(readFileSync(join(realMigrations, 'meta', '_journal.json'), 'utf8'));
}

/** A migrations folder holding only the first `count` migrations: an older release's schema. */
function oldMigrations(count: number): string {
  const folder = join(dir, 'old-migrations');
  mkdirSync(join(folder, 'meta'), { recursive: true });
  const journal = readJournal();
  const entries = journal.entries.slice(0, count);
  writeFileSync(join(folder, 'meta', '_journal.json'), JSON.stringify({ ...journal, entries }));
  for (const { tag } of entries)
    cpSync(join(realMigrations, `${tag}.sql`), join(folder, `${tag}.sql`));
  return folder;
}

describe('pendingMigrations', () => {
  it('counts every migration for a database that has none applied', () => {
    const client = new Database(':memory:');
    const total = readJournal().entries.length;
    expect(pendingMigrations(client, realMigrations)).toBe(total);
  });

  it('counts none for a fully migrated database and the missing ones for an older one', () => {
    const old = new Database(join(dir, 'old.db'));
    migrate(drizzle({ client: old }), { migrationsFolder: oldMigrations(3) });
    const total = readJournal().entries.length;
    expect(pendingMigrations(old, realMigrations)).toBe(total - 3);
    old.close();

    const db = testDatabase();
    expect(pendingMigrations(db.$client, realMigrations)).toBe(0);
  });
});

describe('snapshotDatabase and pruneSnapshots', () => {
  it('writes a readable copy, including data still in the WAL', () => {
    const path = join(dir, 'data', 'tincazz.db');
    const db = openDatabase(path);
    db.$client.exec("INSERT INTO job_runs (name, last_run_at) VALUES ('probe', 7)");
    const file = snapshotDatabase(
      db.$client,
      backupDir(path),
      'daily',
      Date.UTC(2026, 11, 9, 10, 15, 30),
    );
    expect(file.endsWith('daily-20261209T101530Z.db')).toBe(true);
    const copy = new Database(file, { readonly: true });
    expect(
      copy.prepare('SELECT last_run_at AS t FROM job_runs WHERE name = ?').get('probe'),
    ).toEqual({ t: 7 });
    copy.close();
    closeDatabase(db);
  });

  it('keeps only the newest snapshots of a prefix and never touches other files', () => {
    const backups = join(dir, 'backups');
    mkdirSync(backups);
    for (const name of [
      'daily-1.db',
      'daily-2.db',
      'daily-3.db',
      'daily-4.db',
      'pre-migrate-1.db',
      'daily-9.db.tmp',
      'notes.txt',
    ]) {
      writeFileSync(join(backups, name), '');
    }
    expect(pruneSnapshots(backups, 'daily', 2)).toEqual(['daily-1.db', 'daily-2.db']);
    expect(readdirSync(backups).sort()).toEqual([
      'daily-3.db',
      'daily-4.db',
      'notes.txt',
      'pre-migrate-1.db',
    ]);
    expect(pruneSnapshots(join(dir, 'missing'), 'daily', 2)).toEqual([]);
  });
});

describe('backupDatabase', () => {
  it('writes a readable online copy and leaves no temporary file', async () => {
    const path = join(dir, 'data', 'tincazz.db');
    const db = openDatabase(path);
    db.$client.exec("INSERT INTO job_runs (name, last_run_at) VALUES ('probe', 9)");
    const file = await backupDatabase(db.$client, backupDir(path), 'daily', Date.UTC(2026, 0, 2));
    const copy = new Database(file, { readonly: true });
    expect(
      copy.prepare('SELECT last_run_at AS t FROM job_runs WHERE name = ?').get('probe'),
    ).toEqual({ t: 9 });
    copy.close();
    expect(readdirSync(backupDir(path)).filter((name) => name.endsWith('.tmp'))).toEqual([]);
    closeDatabase(db);
  });

  it('rejects when the backup folder cannot be created', async () => {
    const path = join(dir, 'data', 'tincazz.db');
    const db = openDatabase(path);
    const bad = join(dir, 'file-not-folder');
    writeFileSync(bad, '');
    await expect(backupDatabase(db.$client, join(bad, 'sub'), 'daily', 1)).rejects.toThrow();
    closeDatabase(db);
  });
});

describe('openDatabase snapshot before migrating', () => {
  it('writes no snapshot for a new database or an up-to-date one', () => {
    const path = join(dir, 'data', 'tincazz.db');
    closeDatabase(openDatabase(path));
    closeDatabase(openDatabase(path));
    expect(existsSync(backupDir(path))).toBe(false);
  });

  it('snapshots an older database before applying the missing migrations', () => {
    const path = join(dir, 'data', 'tincazz.db');
    mkdirSync(join(dir, 'data'));
    const old = new Database(path);
    migrate(drizzle({ client: old }), { migrationsFolder: oldMigrations(5) });
    old.close();

    closeDatabase(openDatabase(path));

    const files = readdirSync(backupDir(path));
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/^pre-migrate-.*\.db$/);
    const copy = new Database(join(backupDir(path), files[0] as string), { readonly: true });
    expect(copy.prepare('SELECT count(*) AS n FROM __drizzle_migrations').get()).toEqual({ n: 5 });
    copy.close();
  });

  it('refuses to migrate when the snapshot cannot be written', () => {
    const path = join(dir, 'data', 'tincazz.db');
    mkdirSync(join(dir, 'data'));
    const old = new Database(path);
    migrate(drizzle({ client: old }), { migrationsFolder: oldMigrations(5) });
    old.close();
    // A file where the backups folder should be.
    writeFileSync(backupDir(path), '');

    expect(() => openDatabase(path)).toThrow(/Not migrating/);

    const untouched = new Database(path, { readonly: true });
    expect(untouched.prepare('SELECT count(*) AS n FROM __drizzle_migrations').get()).toEqual({
      n: 5,
    });
    untouched.close();
  });
});

describe('deleted data', () => {
  it('is overwritten and compacted away after a purge', () => {
    const file = join(dir, 'secure', 'tincazz.db');
    const db = openDatabase(file);
    const marker = 'SECRET-MARKER-'.repeat(8);
    db.$client.exec(
      `INSERT INTO ai_chat_turns (reply_id, guild_id, channel_id, user_id, question, answer, created_at) VALUES ('r', 'g', 'c', 'u', '${marker}', 'a', 1)`,
    );
    db.$client.exec('DELETE FROM ai_chat_turns');
    compactDatabase(db);
    closeDatabase(db);
    for (const name of ['', '-wal']) {
      const path = `${file}${name}`;
      const bytes = existsSync(path) ? readFileSync(path).toString('latin1') : '';
      expect(bytes.includes('SECRET-MARKER')).toBe(false);
    }
  });

  it('leaves the file as it is after a small purge, and still holds no copy', () => {
    const file = join(dir, 'small', 'tincazz.db');
    const db = openDatabase(file);
    const marker = 'SMALL-MARKER-'.repeat(400);
    const insert = db.$client.prepare(
      "INSERT INTO ai_chat_turns (reply_id, guild_id, channel_id, user_id, question, answer, created_at) VALUES (?, 'g', 'c', 'u', ?, 'a', 1)",
    );
    for (let n = 0; n < 4; n++) insert.run(`r${n}`, marker);
    db.$client.pragma('wal_checkpoint(TRUNCATE)');
    const size = statSync(file).size;
    db.$client.exec('DELETE FROM ai_chat_turns');

    expect(compactDatabase(db)).toBe(false);

    expect(Number(db.$client.pragma('freelist_count', { simple: true }))).toBeGreaterThan(0);
    expect(statSync(file).size).toBe(size);
    expect(statSync(`${file}-wal`).size).toBe(0);
    closeDatabase(db);
    for (const name of ['', '-wal']) {
      const path = `${file}${name}`;
      const bytes = existsSync(path) ? readFileSync(path).toString('latin1') : '';
      expect(bytes.includes('SMALL-MARKER')).toBe(false);
    }
  });

  it('gives the space back once over a quarter of the file is free', () => {
    const file = join(dir, 'large', 'tincazz.db');
    const db = openDatabase(file);
    const insert = db.$client.prepare(
      "INSERT INTO ai_chat_turns (reply_id, guild_id, channel_id, user_id, question, answer, created_at) VALUES (?, 'g', 'c', 'u', ?, 'a', 1)",
    );
    for (let n = 0; n < 400; n++) insert.run(`r${n}`, 'LARGE-MARKER-'.repeat(400));
    db.$client.pragma('wal_checkpoint(TRUNCATE)');
    const size = statSync(file).size;
    db.$client.exec('DELETE FROM ai_chat_turns');
    const pages = Number(db.$client.pragma('page_count', { simple: true }));
    expect(Number(db.$client.pragma('freelist_count', { simple: true }))).toBeGreaterThan(
      pages * compactFreeShare,
    );

    expect(compactDatabase(db)).toBe(true);

    expect(db.$client.pragma('freelist_count', { simple: true })).toBe(0);
    expect(statSync(file).size).toBeLessThan(size / 2);
    closeDatabase(db);
    expect(readFileSync(file).toString('latin1').includes('LARGE-MARKER')).toBe(false);
  });
});
