import { container } from '@sapphire/framework';
import { type ContainerBuilder, RESTJSONErrorCodes } from 'discord.js';
import { markOwnDelete } from '../moderation/own-deletes.js';
import { cardReply } from './index.js';

/**
 * A card the bot keeps posted in one channel per guild (the honeypot warning, the join gate panel):
 * edited in place, re-posted when someone deletes it, and checked at startup.
 */

export type EnsureResult = 'unset' | 'edited' | 'reposted' | 'stale' | 'failed';

/** Where a guild's card lives; no channel means the feature is off. */
export interface CardPlace {
  channelId?: string;
  messageId?: string;
}

export interface SyncedCardSpec<State extends CardPlace> {
  /** Names the shared state and starts log lines, such as `Honeypot card`. */
  label: string;
  read(guildId: string): State;
  render(state: State): ContainerBuilder;
  /** Stores a re-posted card's ID only while the card is still current. */
  store(
    guildId: string,
    current: State & { channelId: string },
    messageId: string,
    now: number,
  ): boolean;
  /** Guilds that have a card, for the startup check. */
  guilds(): string[];
  /** How long `scheduleRefresh` waits, so a burst of changes makes one edit. */
  debounceMs: number;
  /** Pause between two guilds in the startup check. */
  readyStaggerMs: number;
}

interface CardSyncState {
  timers: Map<string, NodeJS.Timeout>;
  chains: Map<string, Promise<EnsureResult>>;
}

declare module '@sapphire/pieces' {
  interface Container {
    /** Per synced card: pending refreshes and in-flight syncs per guild. Lost on restart. */
    syncedCards?: Map<string, CardSyncState>;
  }
}

function errorCode(error: unknown): unknown {
  return (error as { code?: unknown } | null)?.code;
}

async function sendableChannel(channelId: string) {
  const { channels } = container.client;
  const channel = channels.cache.get(channelId) ?? (await channels.fetch(channelId));
  return channel?.isSendable() ? channel : undefined;
}

/** Best-effort delete of a card the bot posted; never throws. */
export async function deleteSyncedCard(
  channelId: string,
  messageId: string,
  label = 'Card',
): Promise<boolean> {
  try {
    const channel = await sendableChannel(channelId);
    if (!channel) {
      return false;
    }
    markOwnDelete(channelId, messageId);
    await channel.messages.delete(messageId);
    return true;
  } catch (error) {
    container.logger.warn(`${label}: could not delete card ${messageId}`, error);
    return false;
  }
}

export interface SyncedCard {
  /**
   * Edits the stored card, or re-posts it (only on Unknown Message) and stores the new ID.
   * Serialized per guild; never throws.
   */
  ensure(guildId: string): Promise<EnsureResult>;
  /** Trailing debounce per guild; the edit reads the latest state when it fires. */
  scheduleRefresh(guildId: string): void;
  /** `ensure` for each guild with a card that the client is in, staggered; errors logged. */
  ensureAll(staggerMs?: number): Promise<void>;
  /** Re-posts when `message.id` is the stored card; returns whether it did. */
  onDeleted(message: { id: string; guildId: string | null }): Promise<boolean>;
  /** `onDeleted` for a bulk delete: re-posts once when `ids` holds the stored card. */
  onBulkDeleted(guildId: string, ids: Iterable<string>): Promise<boolean>;
  /** Clears pending timers and chains; for tests. */
  reset(): void;
}

/** Builds the sync for one kind of card. Its state is on the container, keyed by `label`. */
export function syncedCard<State extends CardPlace>(spec: SyncedCardSpec<State>): SyncedCard {
  const { label } = spec;
  // Held on the container so every loaded copy of this module (pieces included) shares one state.
  const state = (): CardSyncState => {
    container.syncedCards ??= new Map();
    let found = container.syncedCards.get(label);
    if (!found) {
      found = { timers: new Map(), chains: new Map() };
      container.syncedCards.set(label, found);
    }
    return found;
  };

  async function run(guildId: string): Promise<EnsureResult> {
    try {
      const current = spec.read(guildId);
      const { channelId, messageId } = current;
      if (channelId === undefined) {
        return 'unset';
      }
      const channel = await sendableChannel(channelId);
      if (!channel) {
        container.logger.warn(`${label}: channel ${channelId} in guild ${guildId} is not sendable`);
        return 'failed';
      }
      if (messageId !== undefined) {
        try {
          // No fetch first: the cache may still hold a message Discord already deleted.
          await channel.messages.edit(messageId, { components: [spec.render(current)] });
          return 'edited';
        } catch (error) {
          if (errorCode(error) !== RESTJSONErrorCodes.UnknownMessage) {
            container.logger.warn(`${label}: could not edit the card in guild ${guildId}`, error);
            return 'failed';
          }
        }
      }
      const sent = await channel.send(cardReply(spec.render(current)));
      if (!spec.store(guildId, { ...current, channelId }, sent.id, Date.now())) {
        // The feature moved or was turned off while posting: drop the orphan.
        await deleteSyncedCard(channelId, sent.id, label);
        return 'stale';
      }
      return 'reposted';
    } catch (error) {
      container.logger.warn(`${label}: could not sync the card in guild ${guildId}`, error);
      return 'failed';
    }
  }

  const ensure = (guildId: string): Promise<EnsureResult> => {
    const { chains } = state();
    const prev = chains.get(guildId) ?? Promise.resolve<EnsureResult>('unset');
    const next = prev.catch(() => 'failed' as const).then(() => run(guildId));
    chains.set(guildId, next);
    const cleanup = () => {
      if (chains.get(guildId) === next) {
        chains.delete(guildId);
      }
    };
    // Both branches handled, so this derived promise can never reject unhandled.
    next.then(cleanup, cleanup);
    return next;
  };

  const onDeleted = async (message: { id: string; guildId: string | null }) => {
    try {
      if (message.guildId === null) {
        return false;
      }
      if (spec.read(message.guildId).messageId !== message.id) {
        return false;
      }
      return (await ensure(message.guildId)) === 'reposted';
    } catch (error) {
      container.logger.warn(`${label}: could not re-post a deleted card`, error);
      return false;
    }
  };

  return {
    ensure,
    scheduleRefresh(guildId) {
      const { timers } = state();
      if (timers.has(guildId)) {
        return;
      }
      timers.set(
        guildId,
        setTimeout(() => {
          timers.delete(guildId);
          ensure(guildId).catch((error: unknown) => {
            container.logger.warn(`${label}: refresh failed in guild ${guildId}`, error);
          });
        }, spec.debounceMs),
      );
    },
    async ensureAll(staggerMs = spec.readyStaggerMs) {
      try {
        const guilds = spec.guilds().filter((id) => container.client.guilds.cache.has(id));
        for (const [index, guildId] of guilds.entries()) {
          if (index > 0) {
            await new Promise((resolve) => setTimeout(resolve, staggerMs));
          }
          const result = await ensure(guildId);
          if (result === 'failed') {
            container.logger.warn(`${label}: startup sync failed in guild ${guildId}`);
          }
        }
      } catch (error) {
        container.logger.error(`${label}: startup sync failed`, error);
      }
    },
    onDeleted,
    async onBulkDeleted(guildId, ids) {
      try {
        const { messageId } = spec.read(guildId);
        if (messageId === undefined) {
          return false;
        }
        for (const id of ids) {
          if (id === messageId) {
            return await onDeleted({ id, guildId });
          }
        }
        return false;
      } catch (error) {
        container.logger.warn(`${label}: could not handle a bulk delete`, error);
        return false;
      }
    },
    reset() {
      const { timers, chains } = state();
      for (const timer of timers.values()) {
        clearTimeout(timer);
      }
      timers.clear();
      chains.clear();
    },
  };
}
