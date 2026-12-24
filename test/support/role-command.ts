import { Collection, type Guild, PermissionFlagsBits, PermissionsBitField } from 'discord.js';
import { vi } from 'vitest';

export interface CommandMemberOptions {
  bot?: boolean;
  held?: string[];
  /** Guild-level permission bits (default: Manage Roles). */
  permissions?: bigint;
  highest?: number;
}

/**
 * A guild for the role commands: the roles `10` (plain) and `11` (grants Ban Members), a bot highest
 * at position 8, the caller `9` and the target `5`. `members.fetch()` lists every member.
 */
export function commandGuild(guildId: string) {
  const role = (id: string, permissions = 0n) => ({
    id,
    guild: { id: guildId },
    position: 2,
    managed: false,
    permissions: { bitfield: permissions },
  });
  const roles = new Collection([
    ['10', role('10')],
    ['11', role('11', PermissionFlagsBits.BanMembers)],
  ]);
  const members = new Collection<string, ReturnType<typeof makeMember>>();

  function makeMember(id: string, options: CommandMemberOptions) {
    return {
      id,
      joinedTimestamp: null,
      get guild(): Guild {
        return guild as unknown as Guild;
      },
      pending: false,
      user: { id, bot: options.bot ?? false },
      permissions: new PermissionsBitField(options.permissions ?? PermissionFlagsBits.ManageRoles),
      roles: {
        cache: new Map((options.held ?? []).map((roleId) => [roleId, {}])),
        highest: { position: options.highest ?? 6 },
        add: vi.fn(async (_roleId: string, _reason: string) => {}),
        remove: vi.fn(async (_roleId: string, _reason: string) => {}),
      },
    };
  }

  function join(id: string, options: CommandMemberOptions = {}) {
    const member = makeMember(id, options);
    members.set(id, member);
    return member;
  }

  const fetch = vi.fn(async (query?: { user: string; force: boolean }): Promise<unknown> => {
    if (!query) return members;
    const member = members.get(query.user);
    if (!member) throw new Error('Unknown Member');
    return member;
  });

  const guild = {
    id: guildId,
    available: true,
    async fetch() {
      return this;
    },
    ownerId: '0',
    get memberCount() {
      return members.size;
    },
    channels: { cache: new Map() },
    roles: { cache: roles },
    members: {
      cache: members,
      fetch,
      me: {
        id: 'me',
        roles: { highest: { position: 8 } },
        permissions: new PermissionsBitField(PermissionFlagsBits.ManageRoles),
      },
    },
  };

  join('9');
  const target = join('5');
  return { guild, roles, fetch, join, target };
}
