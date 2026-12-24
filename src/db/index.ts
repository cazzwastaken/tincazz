import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { type BetterSQLite3Database, drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import {
  backupConfig,
  backupDir,
  pendingMigrations,
  pruneSnapshots,
  snapshotDatabase,
} from './backup.js';
import * as schema from './schema.js';

export type Db = BetterSQLite3Database<typeof schema> & { $client: Database.Database };

export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
export type DbOrTx = Db | Tx;

// Resolves to the repo's drizzle/ folder from both src/db (tsx) and dist/db (compiled).
const migrationsFolder = fileURLToPath(new URL('../../drizzle', import.meta.url));

/**
 * Opens the database (creating its directory), applies pending migrations and returns it. When
 * migrations are pending on a database that already has data, a snapshot is written first and
 * the start fails if it cannot be: migrations only move forward, and a bad one deploys itself.
 */
export function openDatabase(path: string): Db {
  if (path !== ':memory:') {
    mkdirSync(dirname(path), { recursive: true });
  }
  const client = new Database(path);
  configureConnection(client);
  if (path !== ':memory:') snapshotBeforeMigrating(client, path);
  const db = drizzle({ client, schema });
  migrate(db, { migrationsFolder });
  return db;
}

/** The settings every connection runs with: `openDatabase` sets them before migrating. */
export function configureConnection(client: Database.Database): void {
  client.pragma('journal_mode = WAL');
  client.pragma('foreign_keys = ON');
  client.pragma('busy_timeout = 5000');
  // Deleted rows are overwritten with zeros, so a purge does not leave the data in free pages.
  client.pragma('secure_delete = ON');
  // With WAL, NORMAL cannot corrupt the database; a power cut can only lose the last commits.
  client.pragma('synchronous = NORMAL');
}

function snapshotBeforeMigrating(client: Database.Database, path: string): void {
  const pending = pendingMigrations(client, migrationsFolder);
  const hasData = client
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '__drizzle_migrations'")
    .get();
  // A new database has nothing to lose.
  if (pending === 0 || !hasData) return;
  const dir = backupDir(path);
  try {
    snapshotDatabase(client, dir, 'pre-migrate', Date.now());
    pruneSnapshots(dir, 'pre-migrate', backupConfig.keepPreMigrate);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Not migrating: could not snapshot the database into ${dir} first (${pending} pending): ${reason}`,
    );
  }
}

/** The share of the file that must be free pages before a purge is worth a `VACUUM`. */
export const compactFreeShare = 0.25;

/**
 * Run after a purge, so it leaves no copy in the files. `secure_delete` already zeroed the rows in
 * the database file, but the write-ahead log still holds the pages as they were: the checkpoint
 * writes it back and empties it, at a cost that follows the purge. `VACUUM` rewrites the whole
 * database while the process waits, so it only runs when over `compactFreeShare` of the file is
 * free pages; below that the pages are reused by later writes. Returns whether it vacuumed.
 */
export function compactDatabase(db: Db): boolean {
  const client = db.$client;
  if (client.memory) return false;
  const free = Number(client.pragma('freelist_count', { simple: true }));
  const pages = Number(client.pragma('page_count', { simple: true }));
  const vacuum = free > pages * compactFreeShare;
  if (vacuum) client.exec('VACUUM');
  client.pragma('wal_checkpoint(TRUNCATE)');
  return vacuum;
}

export function closeDatabase(db: Db): void {
  db.$client.close();
}

declare module '@sapphire/pieces' {
  interface Container {
    db: Db;
  }
}
