import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type Database from 'better-sqlite3';

/** Snapshots kept per kind: the newest ones stay, older ones are deleted after each new one. */
export const backupConfig = {
  keepPreMigrate: 5,
  keepDaily: 7,
  /** A pre-migration snapshot is deleted after this long (7 days), however few there are. */
  preMigrateMaxAgeMs: 7 * 86_400_000,
} as const;

/** Where snapshots go: next to the database, on the same persistent volume. */
export function backupDir(databasePath: string): string {
  return join(dirname(databasePath), 'backups');
}

interface JournalEntry {
  when: number;
}

/**
 * How many migrations in `migrationsFolder` are not applied yet, judged like Drizzle's migrator:
 * an entry is pending when it is newer than the newest applied one.
 */
export function pendingMigrations(client: Database.Database, migrationsFolder: string): number {
  const journal = JSON.parse(
    readFileSync(join(migrationsFolder, 'meta', '_journal.json'), 'utf8'),
  ) as { entries: JournalEntry[] };
  const hasTable = client
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '__drizzle_migrations'")
    .get();
  if (!hasTable) return journal.entries.length;
  const row = client.prepare('SELECT max(created_at) AS last FROM __drizzle_migrations').get() as {
    last: number | null;
  };
  const last = row.last ?? Number.NEGATIVE_INFINITY;
  return journal.entries.filter((entry) => entry.when > last).length;
}

/** `20261209T101530Z`: sortable, so the newest snapshot has the greatest name. */
function stamp(now: number): string {
  return new Date(now).toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
}

/**
 * Writes a consistent copy of the open database to `<dir>/<prefix>-<time>.db` with `VACUUM INTO`
 * (it includes everything in the WAL) and returns its path. The copy is written under a temporary
 * name and renamed, so a crash never leaves a partial file that looks like a snapshot.
 */
export function snapshotDatabase(
  client: Database.Database,
  dir: string,
  prefix: string,
  now: number,
): string {
  mkdirSync(dir, { recursive: true });
  const target = join(dir, `${prefix}-${stamp(now)}.db`);
  const temporary = `${target}.tmp`;
  rmSync(temporary, { force: true });
  if (existsSync(target)) return target;
  try {
    client.exec(`VACUUM INTO '${temporary.replaceAll("'", "''")}'`);
  } catch (error) {
    // A full disk can leave a partial file; do not let it sit there.
    rmSync(temporary, { force: true });
    throw error;
  }
  renameSync(temporary, target);
  return target;
}

/**
 * Like `snapshotDatabase`, for a running bot: better-sqlite3's online backup copies in chunks
 * and yields to the event loop between them, where `VACUUM INTO` would stall the gateway for as
 * long as the copy takes. Consistent while the bot keeps writing.
 */
export async function backupDatabase(
  client: Database.Database,
  dir: string,
  prefix: string,
  now: number,
): Promise<string> {
  mkdirSync(dir, { recursive: true });
  const target = join(dir, `${prefix}-${stamp(now)}.db`);
  const temporary = `${target}.tmp`;
  rmSync(temporary, { force: true });
  if (existsSync(target)) return target;
  try {
    await client.backup(temporary);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
  renameSync(temporary, target);
  return target;
}

/** Deletes all but the newest `keep` snapshots named `<prefix>-*.db` (and stray temporary files). */
export function pruneSnapshots(dir: string, prefix: string, keep: number): string[] {
  if (!existsSync(dir)) return [];
  const names = readdirSync(dir);
  for (const name of names) {
    if (name.startsWith(`${prefix}-`) && name.endsWith('.db.tmp')) rmSync(join(dir, name));
  }
  const snapshots = names
    .filter((name) => name.startsWith(`${prefix}-`) && name.endsWith('.db'))
    .sort();
  const doomed = snapshots.slice(0, Math.max(0, snapshots.length - keep));
  for (const name of doomed) rmSync(join(dir, name));
  return doomed;
}

/** The time in a snapshot's name (`pre-migrate-20261209T101530Z.db`), or undefined. */
function snapshotTime(name: string, prefix: string): number | undefined {
  const match = new RegExp(
    `^${prefix}-(\\d{4})(\\d{2})(\\d{2})T(\\d{2})(\\d{2})(\\d{2})Z\\.db$`,
  ).exec(name);
  if (!match) return undefined;
  const [year, month, day, hour, minute, second] = match.slice(1).map(Number) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  return Date.UTC(year, month - 1, day, hour, minute, second);
}

/**
 * Deletes snapshots named `<prefix>-*.db` older than `maxAgeMs`. A snapshot holds everything the
 * database held when it was written, so one that is never replaced would keep a removed server's
 * data for good.
 */
export function pruneSnapshotsByAge(
  dir: string,
  prefix: string,
  maxAgeMs: number,
  now: number,
): string[] {
  if (!existsSync(dir)) return [];
  const doomed = readdirSync(dir).filter((name) => {
    const at = snapshotTime(name, prefix);
    return at !== undefined && now - at > maxAgeMs;
  });
  for (const name of doomed) rmSync(join(dir, name));
  return doomed;
}
