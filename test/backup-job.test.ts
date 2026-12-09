import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { container } from '@sapphire/framework';
import type { Client } from 'discord.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { backupDir } from '../src/db/backup.js';
import { closeDatabase, openDatabase } from '../src/db/index.js';
import { createDatabaseBackupJob } from '../src/features/backup/index.js';

let dir: string;
let path: string;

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

describe('database backup job', () => {
  it('writes one daily snapshot and keeps the newest seven', async () => {
    const job = createDatabaseBackupJob();
    const start = Date.UTC(2026, 0, 1);
    for (let day = 0; day < 10; day++) {
      expect(await job.run({} as Client<true>, start + day * 86_400_000)).toBe(true);
    }
    const files = readdirSync(backupDir(path)).sort();
    expect(files).toHaveLength(7);
    expect(files[0]).toBe('daily-20260104T000000Z.db');
  });

  it('is a no-op for an in-memory database', async () => {
    closeDatabase(container.db);
    container.db = openDatabase(':memory:');
    expect(await createDatabaseBackupJob().run({} as Client<true>, 0)).toBe(true);
  });
});
