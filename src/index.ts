import { container } from '@sapphire/framework';
import { createClient } from './client.js';
import { parseEnv } from './config/env.js';
import { closeDatabase, type Db, openDatabase } from './db/index.js';
import { createAiChatRuntime } from './features/ai-chat/index.js';
import { clearHeartbeat, startGatewayWatchdog } from './features/health/index.js';
import { configureImageWork } from './features/imaging/index.js';
import { createShutdown, stopOnShutdown, stopTimers, trackListeners } from './shutdown.js';

const env = parseEnv(process.env);
const client = createClient(env);
let db: Db | undefined;
// Before login loads the listeners, so a shutdown can wait for what they are doing.
trackListeners();

const shutdown = createShutdown({
  logger: client.logger,
  async stopIntake() {
    stopTimers();
    // Only the gateway: `client.destroy()` also drops the REST token, which work in flight needs.
    // discord.js types the method as private.
    await (client.ws as unknown as { destroy(): Promise<void> }).destroy();
  },
  async close() {
    await client.destroy();
    if (db) closeDatabase(db);
  },
  exit: (code) => process.exit(code),
  // Docker sends SIGKILL 10 s after SIGTERM, so both stay under that.
  drainMs: 7000,
  timeoutMs: 9000,
});
process.on('SIGINT', () => void shutdown('SIGINT', 0));
process.on('SIGTERM', () => void shutdown('SIGTERM', 0));
// A rejected promise nobody awaited is logged and the bot keeps running; node would exit.
process.on('unhandledRejection', (reason) => {
  client.logger.error('Unhandled promise rejection', reason);
});
// After an uncaught exception the process state is unknown: leave, and let the restart policy
// bring the bot back.
process.on('uncaughtException', (error) => {
  client.logger.fatal('Uncaught exception', error);
  void shutdown('uncaughtException', 1);
});

try {
  // First: until this run connects, the healthcheck must not see the last run's file. A failure
  // here is logged as fatal like any other startup error.
  clearHeartbeat(env.DATABASE_PATH);
  db = openDatabase(env.DATABASE_PATH);
  container.db = db;
  container.aiChat = createAiChatRuntime(env);
  client.logger.info(
    container.aiChat
      ? `AI chat is on (model ${container.aiChat.model})`
      : 'AI chat is off (no REFUSELESS_API_KEY)',
  );
  client.logger.info(`Database ready at ${env.DATABASE_PATH}`);
  const imageWork = configureImageWork({ override: env.IMAGE_CONCURRENCY });
  client.logger.info(
    `Image jobs: ${imageWork.jobs} at a time${env.IMAGE_CONCURRENCY ? ' (IMAGE_CONCURRENCY)' : ''}, ` +
      `${imageWork.threads} libvips thread(s), ${imageWork.cpus} usable CPU(s)` +
      (imageWork.quota === undefined ? '' : ` (cgroup quota ${imageWork.quota.toFixed(2)})`),
  );
  // A gateway that stays down is not coming back: exit 1, and the restart policy starts a new bot.
  stopOnShutdown(
    startGatewayWatchdog(client, (reason) => {
      client.logger.error(`Gateway watchdog: ${reason}`);
      void shutdown('gateway watchdog', 1);
    }),
  );
  await client.login(env.DISCORD_TOKEN);
} catch (error) {
  client.logger.fatal(error);
  await client.destroy();
  if (db) closeDatabase(db);
  process.exit(1);
}
