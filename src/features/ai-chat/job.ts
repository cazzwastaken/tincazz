import { container } from '@sapphire/framework';
import type { Job } from '../scheduler/runner.js';
import { pruneBudget } from './budget.js';
import { pruneTurns } from './history.js';

/**
 * Hourly: deletes stored AI chat turns past their time to live and budget days older than yesterday, so the questions and answers
 * cannot pile up when the bot is quiet or the feature is off (a turn is also ignored on read).
 */
export function createAiChatPruneJob(): Job {
  return {
    name: 'ai-chat-prune',
    everyMs: 3_600_000,
    async run(_client, now): Promise<boolean> {
      pruneBudget(container.db, now);
      const removed = pruneTurns(container.db, now);
      if (removed > 0) container.logger.debug(`ai chat: pruned ${removed} stored turns`);
      return true;
    },
  };
}
