import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { container } from '@sapphire/framework';
import { type Client, Status } from 'discord.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { closeDatabase, openDatabase } from '../src/db/index.js';
import {
  clearHeartbeat,
  heartbeat,
  heartbeatAge,
  heartbeatPath,
  isHealthy,
  startHeartbeat,
} from '../src/features/health/index.js';

let dir: string;
let path: string;
const shard = { status: Status.Idle as Status };

/** A client whose one shard has `status`; the manager turns ready once and stays so. */
function gateway(status: Status): Client<true> {
  shard.status = status;
  return { ws: { status: Status.Ready, shards: new Map([[0, shard]]) } } as unknown as Client<true>;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'tincazz-health-'));
  path = join(dir, 'data', 'tincazz.db');
  container.db = openDatabase(path);
  container.logger = { debug: vi.fn(), warn: vi.fn() } as unknown as typeof container.logger;
});
afterEach(() => {
  closeDatabase(container.db);
  rmSync(dir, { recursive: true, force: true });
  vi.useRealTimers();
});

/** The packages and built-ins `file` loads at run time, itself and through its relative imports. */
function externalImports(file: string, seen = new Set<string>()): Set<string> {
  const found = new Set<string>();
  if (seen.has(file)) return found;
  seen.add(file);
  const imports = readFileSync(file, 'utf8').matchAll(
    /^(?:import|export)\s(?!type\b)(?:[^'";]*?\sfrom\s)?\s*['"]([^'"]+)['"]|\bimport\(\s*['"]([^'"]+)['"]/gm,
  );
  for (const [, declared, dynamic] of imports) {
    const target = declared ?? dynamic ?? '';
    if (!target.startsWith('.')) found.add(target);
    else {
      const next = resolve(dirname(file), target.replace(/\.js$/, '.ts'));
      for (const name of externalImports(next, seen)) found.add(name);
    }
  }
  return found;
}

describe('heartbeat', () => {
  it('keeps the bot framework out of the healthcheck, which starts every 30 seconds', () => {
    const src = resolve(import.meta.dirname, '../src');
    // The walk does see the framework where it is imported.
    expect(externalImports(join(src, 'features/health/index.ts'))).toContain('@sapphire/framework');
    const packages = [...externalImports(join(src, 'healthcheck.ts'))].filter(
      (name) => !name.startsWith('node:'),
    );
    expect(packages).toEqual(['zod']);
  });

  it('judges health from the file age', () => {
    expect(isHealthy(undefined, 1000)).toBe(false);
    expect(isHealthy(1000, 1000 + heartbeat.maxAgeMs)).toBe(true);
    expect(isHealthy(1000, 1001 + heartbeat.maxAgeMs)).toBe(false);
  });

  it("clears the previous run's file as the process starts, before it connects", () => {
    const file = heartbeatPath(path);
    writeFileSync(file, '');
    expect(isHealthy(heartbeatAge(file), Date.now())).toBe(true);
    clearHeartbeat(path);
    expect(heartbeatAge(file)).toBeUndefined();
    // a missing file, and an in-memory database, are fine
    expect(() => clearHeartbeat(path)).not.toThrow();
    expect(() => clearHeartbeat(':memory:')).not.toThrow();
  });

  it("clears the previous run's file at start", () => {
    vi.useFakeTimers();
    const client = gateway(Status.Connecting);
    const file = heartbeatPath(path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, '');
    startHeartbeat(client)();
    expect(heartbeatAge(file)).toBeUndefined();
  });

  it('writes only while the gateway is ready', () => {
    vi.useFakeTimers();
    const client = gateway(Status.Connecting);
    const stop = startHeartbeat(client);
    expect(heartbeatAge(heartbeatPath(path))).toBeUndefined();

    shard.status = Status.Ready;
    vi.advanceTimersByTime(heartbeat.everyMs);
    expect(statSync(heartbeatPath(path)).isFile()).toBe(true);
    stop();
  });

  it('stops writing while a shard reconnects, though the client still says ready', () => {
    vi.useFakeTimers();
    const client = gateway(Status.Ready);
    const stop = startHeartbeat(client);
    const file = heartbeatPath(path);
    expect(statSync(file).isFile()).toBe(true);
    rmSync(file);

    // discord.js keeps `client.ws.status` ready for good; only the shard shows the lost connection.
    shard.status = Status.Connecting;
    vi.advanceTimersByTime(heartbeat.everyMs * 3);
    expect(heartbeatAge(file)).toBeUndefined();

    shard.status = Status.Ready;
    vi.advanceTimersByTime(heartbeat.everyMs);
    expect(statSync(file).isFile()).toBe(true);
    stop();
  });
});
