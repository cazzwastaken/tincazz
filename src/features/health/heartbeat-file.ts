// The heartbeat file on its own, for the Docker healthcheck: a new process every 30 seconds, so this
// module imports only Node built-ins (`test/heartbeat.test.ts` checks the healthcheck's imports).
import { rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const heartbeat = { everyMs: 30_000, maxAgeMs: 120_000 } as const;

/** The file the container healthcheck reads, next to the database on the writable volume. */
export function heartbeatPath(databasePath: string): string {
  return join(dirname(databasePath), 'heartbeat');
}

/** Healthy when the file was touched recently. A missing file (`undefined`) is unhealthy. */
export function isHealthy(modifiedAtMs: number | undefined, now: number): boolean {
  return modifiedAtMs !== undefined && now - modifiedAtMs <= heartbeat.maxAgeMs;
}

/**
 * Removes the last run's heartbeat as the process starts, before it logs in: the file lives on the
 * data volume, so a fresh one left by the container being replaced would otherwise make the new
 * one look healthy before it connected (`docker compose up --wait` would then report a deploy that
 * never logged in as a success). An in-memory database has no file.
 */
export function clearHeartbeat(databasePath: string): void {
  if (databasePath === ':memory:') return;
  rmSync(heartbeatPath(databasePath), { force: true });
}

export function heartbeatAge(path: string): number | undefined {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return undefined;
  }
}
