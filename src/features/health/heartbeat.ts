import { mkdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { container } from '@sapphire/framework';
import type { Client } from 'discord.js';
import { gatewayReady } from './watchdog.js';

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

/**
 * Touches the heartbeat file every 30 seconds while the gateway is connected (`gatewayReady`), so
 * Docker's HEALTHCHECK (`dist/healthcheck.js`) reports a bot whose connection hung as unhealthy.
 */
export function startHeartbeat(client: Client<true>): () => void {
  const { name } = container.db.$client;
  if (container.db.$client.memory) return () => {};
  const path = heartbeatPath(name);
  // The file outlives a restart: do not let the last run's heartbeat vouch for this one.
  rmSync(path, { force: true });
  const beat = (): void => {
    if (!gatewayReady(client)) return;
    try {
      mkdirSync(dirname(path), { recursive: true });
      try {
        const now = new Date();
        utimesSync(path, now, now);
      } catch {
        writeFileSync(path, '');
      }
    } catch (error) {
      container.logger.warn('heartbeat: could not write the file', error);
    }
  };
  beat();
  const timer = setInterval(beat, heartbeat.everyMs);
  timer.unref();
  return () => clearInterval(timer);
}
