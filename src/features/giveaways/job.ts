import { container } from '@sapphire/framework';
import type { Job } from '../scheduler/index.js';
import { giveaway } from './config.js';
import { pruneGiveawayEntries } from './store.js';

/** Daily: deletes the entries of giveaways that finished more than `entryRetentionMs` ago. */
export function createGiveawayPruneJob(): Job {
  return {
    name: 'giveaway-prune',
    everyMs: 86_400_000,
    async run(_client, now): Promise<boolean> {
      const removed = pruneGiveawayEntries(container.db, now - giveaway.entryRetentionMs);
      if (removed > 0) container.logger.debug(`giveaways: pruned ${removed} old entries`);
      return true;
    },
  };
}
