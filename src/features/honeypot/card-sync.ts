import { container } from '@sapphire/framework';
import { deleteSyncedCard, type EnsureResult, syncedCard } from '../ui/card-sync.js';
import { honeypotWarningCard } from './cards.js';
import { honeypotConfig } from './config.js';
import { honeypot, honeypotGuilds, setHoneypotMessage } from './store.js';

export type { EnsureResult };

const label = 'Honeypot card';

const sync = syncedCard({
  label,
  read: (guildId) => honeypot(container.db, guildId),
  render: ({ kicks, lastCaughtAt }) => honeypotWarningCard(kicks, lastCaughtAt),
  store: (guildId, { channelId }, messageId, now) =>
    setHoneypotMessage(container.db, guildId, channelId, messageId, now),
  guilds: () => honeypotGuilds(container.db).map(({ guildId }) => guildId),
  debounceMs: honeypotConfig.cardDebounceMs,
  readyStaggerMs: honeypotConfig.readyStaggerMs,
});

/**
 * Edits the stored card with the current kicks, or re-posts it (only on Unknown Message) and
 * stores the new ID. Serialized per guild; never throws.
 */
export const ensureCard = sync.ensure;

/** Trailing debounce per guild; the edit reads the latest count when it fires. */
export const scheduleCardRefresh = sync.scheduleRefresh;

/** Best-effort delete of a card; never throws. */
export const deleteCard = (channelId: string, messageId: string) =>
  deleteSyncedCard(channelId, messageId, label);

/** ensureCard for each honeypot guild the client is in, `staggerMs` apart; errors logged. */
export const ensureAllCards = sync.ensureAll;

/** Re-posts when `message.id` is the currently stored card; returns whether it did. */
export const onCardDeleted = sync.onDeleted;

/** onCardDeleted for a bulk delete: re-posts once when `ids` holds the stored card. */
export const onCardsDeleted = sync.onBulkDeleted;

/** Clears pending timers and chains; for tests. */
export const resetCardSync = sync.reset;
