import { mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { container } from '@sapphire/framework';
import type { Client } from 'discord.js';
import { heartbeat, heartbeatPath } from './heartbeat-file.js';
import { gatewayReady } from './watchdog.js';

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
