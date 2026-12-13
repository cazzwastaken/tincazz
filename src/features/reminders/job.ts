import { container } from '@sapphire/framework';
import type { Job } from '../scheduler/index.js';
import { pruneReminders } from './store.js';

/** Daily: deletes delivered and failed reminders past the keep time (snooze needs them until then). */
export function createReminderPruneJob(): Job {
  return {
    name: 'reminders-prune',
    everyMs: 86_400_000,
    async run(_client, now): Promise<boolean> {
      const removed = pruneReminders(container.db, now);
      if (removed > 0) container.logger.debug(`reminders: pruned ${removed} old reminders`);
      return true;
    },
  };
}
