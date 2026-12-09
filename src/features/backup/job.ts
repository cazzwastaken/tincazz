import { container } from '@sapphire/framework';
import { backupConfig, backupDatabase, backupDir, pruneSnapshots } from '../../db/backup.js';
import type { Job } from '../scheduler/runner.js';

/**
 * Daily: writes a snapshot of the database next to it and keeps the newest few. This guards
 * against a bad migration or a bad write, not against losing the volume or the host: copy
 * `backups/` off the machine too (docs/deploy.md).
 */
export function createDatabaseBackupJob(): Job {
  return {
    name: 'database-backup',
    everyMs: 86_400_000,
    async run(_client, now): Promise<boolean> {
      const client = container.db.$client;
      if (client.memory) return true;
      const dir = backupDir(client.name);
      const file = await backupDatabase(client, dir, 'daily', now);
      const removed = pruneSnapshots(dir, 'daily', backupConfig.keepDaily);
      container.logger.debug(`database backup: wrote ${file}, removed ${removed.length}`);
      return true;
    },
  };
}
