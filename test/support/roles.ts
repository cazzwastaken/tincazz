import { container } from '@sapphire/framework';
import { Collection } from 'discord.js';
import { vi } from 'vitest';
import type { createClient } from '../../src/client.js';
import { openDatabase } from '../../src/db/index.js';
import { setLogChannel } from '../../src/features/settings/store.js';

/**
 * A fresh database with the mod and config logs of `guildId` in one channel (role changes go to
 * mod, alerts to config); returns that channel's `send`.
 */
export function resetRoleWorld(client: ReturnType<typeof createClient>, guildId: string) {
  container.db = openDatabase(':memory:');
  container.logger = { warn: vi.fn(), info: vi.fn(), error: vi.fn() } as never;
  const send = vi.fn(async (_message: unknown) => ({}));
  client.channels.cache.set('50', { id: '50', isSendable: () => true, send } as never);
  setLogChannel(container.db, guildId, 'mod', '50', 1);
  setLogChannel(container.db, guildId, 'config', '50', 1);
  return send;
}

export const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

/** A guild with the roles `10` and `12`, a bot highest at position 10, and no members yet. */
export function roleGuild(guildId: string) {
  const role = (id: string) => ({
    id,
    guild: { id: guildId },
    position: 2,
    managed: false,
    permissions: { bitfield: 0n },
  });
  const roles = new Collection([
    ['10', role('10')],
    ['12', role('12')],
  ]);
  const members = new Collection<string, ReturnType<typeof makeMember>>();
  const fetch = vi.fn(async () => members);
  // The REST member list, as Discord pages it: ascending by ID, after the cursor, never cached.
  type ListOptions = { limit: number; after: string; cache: false };
  const list = vi.fn(async (options: ListOptions): Promise<Collection<string, unknown>> => {
    const after = BigInt(options.after);
    const page: [string, unknown][] = [...members.entries()]
      .filter(([id]) => BigInt(id) > after)
      .sort(([a], [b]) => (BigInt(a) < BigInt(b) ? -1 : 1))
      .slice(0, options.limit);
    return new Collection(page);
  });
  const guild = {
    id: guildId,
    roles: { cache: roles },
    members: {
      fetch,
      list,
      me: { roles: { highest: { position: 10 } }, permissions: { has: () => true } },
    },
  };

  function makeMember(id: string, options: { bot?: boolean; pending?: boolean; held?: string[] }) {
    const held = new Map((options.held ?? []).map((roleId) => [roleId, {}]));
    // Like discord.js, a single add or remove leaves the cache alone.
    const add = vi.fn(async (_roleId: string, _reason: string) => {});
    const remove = vi.fn(async (_roleId: string, _reason: string) => {});
    return {
      pending: options.pending ?? false,
      user: { id, bot: options.bot ?? false },
      guild,
      roles: { cache: held, add, remove },
    };
  }

  function join(id: string, options: Parameters<typeof makeMember>[1] = {}) {
    const member = makeMember(id, options);
    members.set(id, member);
    return member;
  }

  return { guild: guild as never, roles, fetch, list, join };
}
