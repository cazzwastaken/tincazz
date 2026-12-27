import { container } from '@sapphire/framework';
import type { Job } from '../scheduler/runner.js';
import { closeTicket, resumeTicketCloses } from './close.js';
import { ticketLimits } from './config.js';
import { finishResumedOpens, resumeOpens } from './resume-open.js';
import { clearOldTicketAnswers, idleTickets, ticketSettings } from './store.js';

/** How many idle tickets one run reads, so tickets of servers the bot left can't crowd out the rest. */
const scanned = 1_000;

/**
 * Hourly: removes the form answers of long closed tickets, settles opens left unfinished and closes
 * still `closing`, then closes open tickets with no member message for their server's auto-close
 * time, oldest first and at most `autoCloseBatch` a run, each with its transcript. A ticket someone
 * writes in while the ones before it close stays open.
 */
export const ticketAutoCloseJob: Job = {
  name: 'ticket-autoclose',
  everyMs: ticketLimits.autoCloseEveryMs,
  async run(client, now) {
    const { db } = container;
    clearOldTicketAnswers(db, now);
    await finishResumedOpens(
      db,
      client.guilds.cache,
      resumeOpens(db, now, now - ticketLimits.openingStaleMs),
    );
    await resumeTicketCloses(db, client.guilds.cache);
    const due = idleTickets(db, now, scanned)
      .filter((ticket) => client.guilds.cache.has(ticket.guildId))
      .slice(0, ticketLimits.autoCloseBatch);
    for (const ticket of due) {
      const guild = client.guilds.cache.get(ticket.guildId);
      const hours = ticketSettings(db, ticket.guildId).autoCloseHours;
      if (!guild || !hours) continue;
      await closeTicket(
        db,
        guild,
        ticket,
        {
          closedBy: null,
          reason: `No messages for ${hours} hour${hours === 1 ? '' : 's'}`,
          quietSince: now - hours * 3_600_000,
        },
        Date.now(),
      );
    }
    return true;
  },
};
