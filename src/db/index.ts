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
  client.pragma('journal_mode = WAL');
  client.pragma('foreign_keys = ON');
  client.pragma('busy_timeout = 5000');
  // With WAL, NORMAL cannot corrupt the database; a power cut can only lose the last commits.
  client.pragma('synchronous = NORMAL');
  if (path !== ':memory:') snapshotBeforeMigrating(client, path);
  const db = drizzle({ client, schema });
  migrate(db, { migrationsFolder });
  return db;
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

export function closeDatabase(db: Db): void {
  db.$client.close();
}

declare module '@sapphire/pieces' {
  interface Container {
    db: Db;
  }
}
