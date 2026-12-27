import { container } from '@sapphire/framework';
import { type ContainerBuilder, RESTJSONErrorCodes } from 'discord.js';
import { markOwnDelete } from '../moderation/own-deletes.js';
import { cardReply } from './index.js';

/**
 * A card the bot keeps posted (the honeypot warning and the join gate panel, one per guild; ticket
 * panels and role panels, several per guild): edited in place, re-posted when someone deletes it, and checked at
 * startup.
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

/**
 * Several cards per guild, each under its own key (such as `<guildId>:<panelId>`): the same
 * callbacks as `SyncedCardSpec`, keyed, plus how a key maps to its guild.
 */
export interface SyncedCardsSpec<State extends CardPlace>
  extends Omit<SyncedCardSpec<State>, 'read' | 'store' | 'guilds'> {
  read(key: string): State;
  store(
    key: string,
    current: State & { channelId: string },
    messageId: string,
    now: number,
  ): boolean;
  /** Every key with a card, for the startup check. */
  keys(): string[];
  /** The guild a key's card is in. */
  guildOf(key: string): string;
  /** The keys of one guild, to match a deleted message against its cards. */
  keysIn(guildId: string): string[];
}

interface CardSyncState {
  timers: Map<string, NodeJS.Timeout>;
  chains: Map<string, Promise<EnsureResult>>;
}

declare module '@sapphire/pieces' {
  interface Container {
    /** Per synced card: pending refreshes and in-flight syncs per key. Lost on restart. */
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
   * Serialized per key (the guild for a one-per-guild card); never throws.
   */
  ensure(key: string): Promise<EnsureResult>;
  /** Trailing debounce per key; the edit reads the latest state when it fires. */
  scheduleRefresh(key: string): void;
  /** `ensure` for each card in a guild the client is in, staggered; errors logged. */
  ensureAll(staggerMs?: number): Promise<void>;
  /** Re-posts when `message.id` is a stored card; returns whether it did. */
  onDeleted(message: { id: string; guildId: string | null }): Promise<boolean>;
  /** `onDeleted` for a bulk delete: re-posts each stored card `ids` holds once. */
  onBulkDeleted(guildId: string, ids: Iterable<string>): Promise<boolean>;
  /** Clears pending timers and chains; for tests. */
  reset(): void;
}

/** Builds the sync for one kind of card, one per guild. */
export function syncedCard<State extends CardPlace>(spec: SyncedCardSpec<State>): SyncedCard {
  return syncedCards({
    ...spec,
    keys: () => spec.guilds(),
    guildOf: (guildId) => guildId,
    keysIn: (guildId) => [guildId],
  });
}

/** Builds the sync for one kind of card, several per guild; its state is on the container. */
export function syncedCards<State extends CardPlace>(spec: SyncedCardsSpec<State>): SyncedCard {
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

  async function run(key: string): Promise<EnsureResult> {
    try {
      const current = spec.read(key);
      const { channelId, messageId } = current;
      if (channelId === undefined) {
        return 'unset';
      }
      const channel = await sendableChannel(channelId);
      if (!channel) {
        container.logger.warn(`${label}: channel ${channelId} of ${key} is not sendable`);
        return 'failed';
      }
      if (messageId !== undefined) {
        try {
          // No fetch first: the cache may still hold a message Discord already deleted.
          await channel.messages.edit(messageId, { components: [spec.render(current)] });
          return 'edited';
        } catch (error) {
          if (errorCode(error) !== RESTJSONErrorCodes.UnknownMessage) {
            container.logger.warn(`${label}: could not edit the card of ${key}`, error);
            return 'failed';
          }
        }
      }
      const sent = await channel.send(cardReply(spec.render(current)));
      if (!spec.store(key, { ...current, channelId }, sent.id, Date.now())) {
        // The feature moved or was turned off while posting: drop the orphan.
        await deleteSyncedCard(channelId, sent.id, label);
        return 'stale';
      }
      return 'reposted';
    } catch (error) {
      container.logger.warn(`${label}: could not sync the card of ${key}`, error);
      return 'failed';
    }
  }

  const ensure = (key: string): Promise<EnsureResult> => {
    const { chains } = state();
    const prev = chains.get(key) ?? Promise.resolve<EnsureResult>('unset');
    const next = prev.catch(() => 'failed' as const).then(() => run(key));
    chains.set(key, next);
    const cleanup = () => {
      if (chains.get(key) === next) {
        chains.delete(key);
      }
    };
    // Both branches handled, so this derived promise can never reject unhandled.
    next.then(cleanup, cleanup);
    return next;
  };

  /** Re-posts the cards of `guildId` whose message `deleted` holds; whether any was re-posted. */
  const repostDeleted = async (guildId: string, deleted: (messageId: string) => boolean) => {
    let reposted = false;
    for (const key of spec.keysIn(guildId)) {
      const { messageId } = spec.read(key);
      if (messageId !== undefined && deleted(messageId) && (await ensure(key)) === 'reposted') {
        reposted = true;
      }
    }
    return reposted;
  };

  return {
    ensure,
    scheduleRefresh(key) {
      const { timers } = state();
      if (timers.has(key)) {
        return;
      }
      timers.set(
        key,
        setTimeout(() => {
          timers.delete(key);
          ensure(key).catch((error: unknown) => {
            container.logger.warn(`${label}: refresh failed for ${key}`, error);
          });
        }, spec.debounceMs),
      );
    },
    async ensureAll(staggerMs = spec.readyStaggerMs) {
      try {
        const keys = spec
          .keys()
          .filter((key) => container.client.guilds.cache.has(spec.guildOf(key)));
        for (const [index, key] of keys.entries()) {
          if (index > 0) {
            await new Promise((resolve) => setTimeout(resolve, staggerMs));
          }
          const result = await ensure(key);
          if (result === 'failed') {
            container.logger.warn(`${label}: startup sync failed for ${key}`);
          }
        }
      } catch (error) {
        container.logger.error(`${label}: startup sync failed`, error);
      }
    },
    async onDeleted(message) {
      try {
        if (message.guildId === null) {
          return false;
        }
        return await repostDeleted(message.guildId, (id) => id === message.id);
      } catch (error) {
        container.logger.warn(`${label}: could not re-post a deleted card`, error);
        return false;
      }
    },
    async onBulkDeleted(guildId, ids) {
      try {
        const deleted = new Set(ids);
        return await repostDeleted(guildId, (id) => deleted.has(id));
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
