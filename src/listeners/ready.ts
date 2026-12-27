import { Listener } from '@sapphire/framework';
import type { Client } from 'discord.js';
import { createAiChatPruneJob } from '../features/ai-chat/index.js';
import { seedAntinukeProtection } from '../features/antinuke/index.js';
import { createDatabaseBackupJob } from '../features/backup/index.js';
import { restoreChallengeCards } from '../features/coinflip/index.js';
import { createHistoryPruneJob } from '../features/economy/retention.js';
import { loadGambaEmojis } from '../features/gamba/index.js';
import { gatePanel } from '../features/gate/index.js';
import { startGiveaways } from '../features/giveaways/index.js';
import { createGiveawayPruneJob } from '../features/giveaways/job.js';
import { clearCachedMarks, createGuildCleanupJob } from '../features/guilds/index.js';
import { startHallOfFame } from '../features/halloffame/index.js';
import { createRuntimeLogJob, startHeartbeat } from '../features/health/index.js';
import { createHoneypotRotationJob, ensureAllCards } from '../features/honeypot/index.js';
import { createMemberReconcileJob } from '../features/members/job.js';
import {
  logRecoveredCases,
  type ModerationCase,
  recoverPendingCases,
  startTempBanTimer,
} from '../features/moderation/index.js';
import { startPresence } from '../features/presence/index.js';
import { createReminderPruneJob, startReminderTimer } from '../features/reminders/index.js';
import { rolePanelCards } from '../features/role-panels/index.js';
import { alwaysRoleJob } from '../features/roles/index.js';
import { startJobs } from '../features/scheduler/index.js';
import { screeningJob } from '../features/settings/screening.js';
import { startShopRoleTimer } from '../features/shop/index.js';
import { startTickets, ticketAutoCloseJob } from '../features/tickets/index.js';
import { stopOnShutdown } from '../shutdown.js';

export class ReadyListener extends Listener {
  public constructor(context: Listener.LoaderContext) {
    super(context, { once: true, event: 'clientReady' });
  }

  public override run(client: Client<true>) {
    // First and synchronous: discord.js holds interactions until this event has been emitted, and
    // only this once-only listener runs it, so no case can be in flight yet. A reconnect never
    // gets here again, because cases can legitimately be pending then.
    let recovered: ModerationCase[] = [];
    try {
      recovered = recoverPendingCases(this.container.db);
    } catch {
      this.container.logger.error('Could not recover pending moderation cases');
    }
    this.container.logger.info(
      `Logged in as ${client.user.tag} (${client.guilds.cache.size} guilds)`,
    );
    try {
      // Every server in READY, available or not, has the bot: keep their data.
      clearCachedMarks(this.container.db, client.guilds.cache);
    } catch (error) {
      this.container.logger.error('clearing the marks of present servers failed', error);
    }
    for (const guild of client.guilds.cache.values()) seedAntinukeProtection(guild);
    // After the recovery above: an expiry cut off by a restart is then unknown, never replayed.
    stopOnShutdown(startTempBanTimer(client));
    // Synchronous as well: a purchase still pending here was cut off by the restart.
    stopOnShutdown(startShopRoleTimer(client));
    stopOnShutdown(startReminderTimer(client));
    stopOnShutdown(startPresence(client));
    stopOnShutdown(startHeartbeat(client));
    const stopJobs = startJobs(client, [
      createMemberReconcileJob(),
      screeningJob,
      createGuildCleanupJob(),
      alwaysRoleJob,
      createDatabaseBackupJob(),
      createAiChatPruneJob(),
      createReminderPruneJob(),
      createGiveawayPruneJob(),
      createHistoryPruneJob(),
      createHoneypotRotationJob(),
      ticketAutoCloseJob,
      createRuntimeLogJob(),
    ]);
    stopOnShutdown(stopJobs);
    restoreChallengeCards(client);
    stopOnShutdown(startGiveaways(client));
    stopOnShutdown(startHallOfFame(client));
    void ensureAllCards();
    void gatePanel.ensureAll();
    void rolePanelCards.ensureAll();
    void startTickets(this.container.db);
    void logRecoveredCases(recovered);
    void loadGambaEmojis(async () => (await client.application.emojis.fetch()).values());
  }
}
