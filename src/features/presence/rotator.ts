import { container } from '@sapphire/framework';
import type { Client } from 'discord.js';
import { presence } from './config.js';
import { spinsTodayReader } from './snapshot.js';
import { buildStatuses } from './statuses.js';

/**
 * Shows the server count and a few other lines as the bot's status, moving to the next one every
 * `presence.rotateEveryMs` (the spin total is recounted every `presence.spinsRefreshMs`). Never throws; returns a function that stops the rotation.
 */
export function startPresence(client: Client<true>): () => void {
  let index = 0;
  let last = '';
  const spinsToday = spinsTodayReader(presence.spinsRefreshMs);

  const tick = () => {
    try {
      const statuses = buildStatuses({
        servers: client.guilds.cache.size,
        spinsToday: spinsToday(container.db, Date.now()),
      });
      const status = statuses[index % statuses.length];
      index += 1;
      if (!status) return;
      const key = `${status.type}:${status.text}`;
      if (key === last) return;
      last = key;
      client.user.setPresence({
        status: 'online',
        activities: [{ name: status.text, type: status.type }],
      });
    } catch (error) {
      container.logger.warn(
        `presence: could not update status: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  };

  tick();
  const timer = setInterval(tick, presence.rotateEveryMs);
  timer.unref();
  return () => clearInterval(timer);
}
