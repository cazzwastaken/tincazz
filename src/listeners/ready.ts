import { Listener } from '@sapphire/framework';
import type { Client } from 'discord.js';
import { restoreChallengeCards } from '../features/coinflip/index.js';
import { loadGambaEmojis } from '../features/gamba/index.js';
import { startGiveaways } from '../features/giveaways/index.js';
import { clearCachedMarks, createGuildCleanupJob } from '../features/guilds/index.js';
import { startHallOfFame } from '../features/halloffame/index.js';
import { ensureAllCards } from '../features/honeypot/index.js';
import { createMemberReconcileJob } from '../features/members/job.js';
import { startPolls } from '../features/poll/index.js';
import { startPresence } from '../features/presence/index.js';
import { alwaysRoleJob } from '../features/roles/index.js';
import { startJobs } from '../features/scheduler/index.js';
import { screeningJob } from '../features/settings/screening.js';

export class ReadyListener extends Listener {
  public constructor(context: Listener.LoaderContext) {
    super(context, { once: true, event: 'clientReady' });
  }

  public override run(client: Client<true>) {
    this.container.logger.info(
      `Logged in as ${client.user.tag} (${client.guilds.cache.size} guilds)`,
    );
    try {
      // Every server in READY, available or not, has the bot: keep their data.
      clearCachedMarks(this.container.db, client.guilds.cache);
    } catch (error) {
      this.container.logger.error('clearing the marks of present servers failed', error);
    }
    startPresence(client);
    startJobs(client, [
      createMemberReconcileJob(),
      screeningJob,
      createGuildCleanupJob(),
      alwaysRoleJob,
    ]);
    restoreChallengeCards(client);
    startGiveaways(client);
    startPolls(client);
    startHallOfFame(client);
    void ensureAllCards();
    void loadGambaEmojis(async () => (await client.application.emojis.fetch()).values());
  }
}
