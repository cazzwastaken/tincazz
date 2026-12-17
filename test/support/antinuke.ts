import { container } from '@sapphire/framework';
import {
  AuditLogEvent,
  DiscordAPIError,
  PermissionFlagsBits,
  PermissionsBitField,
  REST,
  RESTJSONErrorCodes,
  Routes,
} from 'discord.js';
import { vi } from 'vitest';
import { moderationRequest } from '../../src/features/moderation/rest.js';

export const nukeIds = {
  guildId: '200000000000000001',
  ownerId: '200000000000000002',
  botId: '200000000000000003',
  actorId: '200000000000000004',
  otherId: '200000000000000005',
  logChannelId: '200000000000000006',
} as const;

const { guildId, ownerId, botId, actorId, otherId } = nukeIds;

/** A role stub: position, permissions and whether an integration manages it. */
export function nukeRole(id: string, position: number, bits = 0n, managed = false) {
  return {
    id,
    name: `role-${id}`,
    guild: { id: guildId },
    position,
    managed,
    tags: null as { botId?: string } | null,
    permissions: new PermissionsBitField(bits),
    comparePositionTo(other: { position: number }) {
      return this.position - other.position;
    },
  };
}
export type NukeRole = ReturnType<typeof nukeRole>;

export function nukeMember(id: string, roles: NukeRole[], bits = 0n) {
  const cache = new Map(roles.map((role) => [role.id, role]));
  const everyone = nukeRole(guildId, 0);
  return {
    id,
    user: { id, bot: id === botId },
    joinedTimestamp: 0 as number | null,
    roles: {
      cache,
      get highest() {
        let top = everyone;
        for (const role of cache.values()) {
          if (role.position > top.position) top = role;
        }
        return top;
      },
    },
    permissions: new PermissionsBitField(bits),
    send: vi.fn(async (_options: { content: string }) => undefined),
  };
}
export type NukeMember = ReturnType<typeof nukeMember>;

export function apiError(code: RESTJSONErrorCodes, status: number) {
  return new DiscordAPIError({ code, message: 'Test denial' }, code, status, 'GET', '/test', {});
}

/** A test barrier that can be released after an asynchronous write reaches a known point. */
export function signal() {
  let resolve!: () => void;
  const promise = new Promise<void>((wake) => {
    resolve = wake;
  });
  return { promise, resolve };
}

type RoleWrite = { user: string; role: string; reason: string };

/** Runs the real dispatch policy before calling the test's role-write transport. */
export function stubRoleDispatch(
  serverId: string,
  remove: (options: RoleWrite) => Promise<unknown>,
  add?: (options: RoleWrite) => Promise<unknown>,
) {
  const beforeRoleDispatch = vi.fn(async (_options: RoleWrite): Promise<void> => undefined);
  const rest = new REST({
    handlerSweepInterval: 0,
    hashSweepInterval: 0,
    makeRequest: moderationRequest(async (url, options) => {
      const parts = url.split('/');
      const role = parts.at(-1) ?? '';
      const user = parts.at(-3) ?? '';
      const headers = options.headers;
      const reason =
        headers && 'X-Audit-Log-Reason' in headers ? String(headers['X-Audit-Log-Reason']) : '';
      try {
        const write = options.method === 'DELETE' ? remove : add;
        if (!write) throw new Error('Unexpected role write');
        await write({ user, role, reason: decodeURIComponent(reason) });
        return new Response(null, { status: 204 });
      } catch (error) {
        if (!(error instanceof DiscordAPIError)) throw error;
        return Response.json(
          { code: error.code, message: error.message },
          { status: error.status },
        );
      }
    }),
  }).setToken('test');
  return {
    beforeRoleDispatch,
    async removeRole(options: RoleWrite) {
      await beforeRoleDispatch(options);
      const { user, role, reason } = options;
      await rest.delete(Routes.guildMemberRole(serverId, user, role), { reason });
    },
    async addRole(options: RoleWrite) {
      await beforeRoleDispatch(options);
      const { user, role, reason } = options;
      await rest.put(Routes.guildMemberRole(serverId, user, role), { reason });
    },
  };
}

const { Administrator, BanMembers, ManageChannels, ManageRoles, ManageMessages } =
  PermissionFlagsBits;

/**
 * A server where the actor holds a removable staff role, a harmless role, a role above the bot
 * and an integration's role; the bot sits at position 10 with Manage Roles.
 */
export function makeNukeWorld() {
  const roles = {
    staff: nukeRole('300000000000000001', 5, BanMembers | ManageChannels),
    mods: nukeRole('300000000000000002', 4, ManageMessages),
    plain: nukeRole('300000000000000003', 3),
    high: nukeRole('300000000000000004', 12, Administrator),
    managed: nukeRole('300000000000000005', 6, ManageRoles, true),
  };
  const everyone = nukeRole(guildId, 0);
  const botRole = nukeRole('300000000000000009', 10, ManageRoles | BanMembers, true);
  botRole.tags = { botId };
  const actor = nukeMember(actorId, Object.values(roles), Administrator);
  const bot = nukeMember(botId, [botRole], ManageRoles | BanMembers);
  const owner = nukeMember(ownerId, []);
  const other = nukeMember(otherId, []);
  const members = new Map<string, NukeMember>(
    [actor, bot, owner, other].map((member) => [member.id, member]),
  );
  const fetch = vi.fn(async ({ user }: { user: string; force?: boolean }) => {
    const found = members.get(user);
    if (!found) throw apiError(RESTJSONErrorCodes.UnknownMember, 404);
    return found;
  });
  const removeRole = vi.fn(
    async ({ user, role }: { user: string; role: string; reason: string }) => {
      members.get(user)?.roles.cache.delete(role);
      return user;
    },
  );
  const addRole = vi.fn(async ({ user, role }: { user: string; role: string; reason: string }) => {
    const found = Object.values(roles).find(({ id }) => id === role);
    if (found) members.get(user)?.roles.cache.set(role, found);
    return user;
  });
  const roleCache = new Map<string, NukeRole>(
    [...Object.values(roles), everyone, botRole].map((role) => [role.id, role]),
  );
  const writes = stubRoleDispatch(guildId, removeRole, addRole);
  const guild = {
    id: guildId,
    name: 'Nuke Test',
    available: true,
    get memberCount() {
      return members.size;
    },
    ownerId: ownerId as string,
    client: { user: { id: botId } },
    roles: {
      everyone,
      cache: roleCache,
      get highest() {
        let top = everyone;
        for (const role of roleCache.values()) {
          if (role.position > top.position) top = role;
        }
        return top;
      },
    },
    members: {
      /** With no options, every member. */
      fetch: async (options?: { user: string; force?: boolean }) =>
        options ? fetch(options) : members,
      cache: members,
      removeRole: writes.removeRole,
      addRole: writes.addRole,
      get me() {
        return members.get(botId);
      },
    },
    fetchOwner: vi.fn(async () => owner),
    fetch: vi.fn(async () => guild),
  };
  return {
    guild,
    roles,
    everyone,
    botRole,
    actor,
    bot,
    owner,
    other,
    members,
    fetch,
    removeRole,
    addRole,
    beforeRoleDispatch: writes.beforeRoleDispatch,
  };
}
export type NukeWorld = ReturnType<typeof makeNukeWorld>;

/** Points `container.client` at a stub with this bot's ID and a mod log channel. */
export function stubNukeClient() {
  const logSend = vi.fn(async (_message: unknown) => undefined);
  const userSend = vi.fn(async (_id: string, _message: unknown) => undefined);
  const channel = { isSendable: () => true, send: logSend };
  container.client = {
    user: { id: botId },
    users: { send: userSend },
    channels: {
      cache: new Map([[nukeIds.logChannelId, channel]]),
      fetch: vi.fn(async () => channel),
    },
  } as never;
  return { logSend, userSend };
}

let nextEntry = 0;
/** An audit log entry of `action` by `executorId`, recorded at `at`. */
export function auditEntry(
  executorId: string | null,
  at: number,
  action: AuditLogEvent = AuditLogEvent.MemberBanAdd,
  id = String(++nextEntry),
) {
  return { id, action, executorId, createdTimestamp: at };
}
