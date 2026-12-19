import { container } from '@sapphire/framework';
import type { DbOrTx } from '../../db/index.js';
import { ticketLimits } from './config.js';
import { openTicketChannels, touchTicket } from './store.js';

interface Tracked {
  guildId: string;
  id: number;
  /** When its last activity was written; -Infinity before the first. */
  writtenAt: number;
}

declare module '@sapphire/pieces' {
  interface Container {
    /** Open tickets by thread or channel, so a message elsewhere costs one map lookup. */
    ticketActivity?: Map<string, Tracked>;
  }
}

const tracked = () => {
  container.ticketActivity ??= new Map();
  return container.ticketActivity;
};

export function trackTicket(channelId: string, guildId: string, id: number): void {
  tracked().set(channelId, { guildId, id, writtenAt: Number.NEGATIVE_INFINITY });
}

export function untrackTicket(channelId: string): void {
  tracked().delete(channelId);
}

/** Rebuilds the map from the database, at startup. */
export function trackOpenTickets(db: DbOrTx): void {
  const map = tracked();
  map.clear();
  for (const { channelId, guildId, id } of openTicketChannels(db)) {
    map.set(channelId, { guildId, id, writtenAt: Number.NEGATIVE_INFINITY });
  }
}

/** A member's message in a ticket: written as its last activity at most once a minute. */
export function noteTicketActivity(db: DbOrTx, channelId: string, now: number): void {
  const entry = tracked().get(channelId);
  if (!entry || now - entry.writtenAt < ticketLimits.activityWriteMs) return;
  entry.writtenAt = now;
  touchTicket(db, entry.guildId, entry.id, now);
}
