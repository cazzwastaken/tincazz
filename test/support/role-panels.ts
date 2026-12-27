import { container } from '@sapphire/framework';
import { OverwriteType, PermissionsBitField, Routes } from 'discord.js';
import { vi } from 'vitest';
import type { createClient } from '../../src/client.js';
import type { Db } from '../../src/db/index.js';
import { encodeRolePanelId } from '../../src/features/role-panels/custom-ids.js';
import { rolePanelCards, rolePanelKey } from '../../src/features/role-panels/panel.js';
import {
  addRolePanelRole,
  createRolePanel,
  getRolePanel,
  type RolePanelInput,
} from '../../src/features/role-panels/store.js';
import { makeButton, makeSelect } from './interaction.js';
import { allBits, ids, memberBits, ticketCommand, ticketWorld } from './tickets.js';

type Client = ReturnType<typeof createClient>;

/** Roles of the stub server, by what they are for; `ids` in `tickets.ts` has the rest. */
export const roleIds = {
  red: '410000000000000001',
  blue: '410000000000000002',
  green: '410000000000000003',
  gate: '410000000000000004',
  senior: '410000000000000005',
} as const;

/** The bot's highest role; the admin's is one lower and `senior` sits between them. */
const botPosition = 10;

/**
 * The ticket server with roles that behave: positions, permissions, channel overwrites, and members
 * whose `roles.add` and `remove` change what they hold, as Discord's member update would. The
 * roles of `roleIds` start plain and low, `senior` above the admin.
 */
export function rolePanelWorld(client: Client) {
  const base = ticketWorld(client);
  const permissions = new Map<string, bigint>();
  const overwrites = new Map<string, bigint>();

  function plainRole(id: string, position = 2) {
    const role = base.addRole(id);
    role.position = position;
    Object.defineProperty(role, 'permissions', {
      get: () => new PermissionsBitField(permissions.get(id) ?? 0n),
    });
    return role;
  }
  for (const id of [ids.guild, ids.staffRole, ids.otherRole, ...Object.values(roleIds)]) {
    plainRole(id);
  }
  plainRole(roleIds.senior, 9);
  base.guild.members.me.roles.highest.position = botPosition;
  const admin = base.members.get(ids.admin);
  if (admin) admin.roles.highest.position = 8;
  // Someone else owns the server, so the admin's rank counts.
  Object.assign(base.guild, { ownerId: '500000000000000099' });
  /** Lets a channel's overwrites be read; only the panel channel ever has any. */
  function readable<T extends { id: string }>(channel: T): T {
    if (!('permissionOverwrites' in channel)) return channel;
    Object.assign(channel.permissionOverwrites as object, {
      cache: {
        get: (roleId: string) => {
          const allow = channel.id === ids.panelChannel ? overwrites.get(roleId) : undefined;
          return allow === undefined
            ? undefined
            : { type: OverwriteType.Role, allow: new PermissionsBitField(allow) };
        },
      },
    });
    return channel;
  }
  for (const channel of base.channels.values()) readable(channel);

  /** A member whose role changes are recorded in `changes` (`+id`, `-id`), in order. */
  function picker(id: string, options: { roles?: string[]; pending?: boolean } = {}) {
    const member = base.join(id, { roles: options.roles ?? [], permissions: memberBits });
    const changes: string[] = [];
    const held = member.roles.cache;
    const add = vi.fn(async (roleId: string, _reason?: string) => {
      held.set(roleId, { id: roleId });
      changes.push(`+${roleId}`);
    });
    const remove = vi.fn(async (roleId: string, _reason?: string) => {
      held.delete(roleId);
      changes.push(`-${roleId}`);
    });
    Object.assign(member, { pending: options.pending ?? false });
    Object.assign(member.roles, { add, remove });
    return {
      member: member as typeof member & { pending: boolean },
      add,
      remove,
      changes,
      held: () => [...held.keys()].sort(),
    };
  }

  return {
    ...base,
    textChannel: (...options: Parameters<typeof base.textChannel>) =>
      readable(base.textChannel(...options)),
    picker,
    /** What a role may do server-wide from now on. */
    grant: (roleId: string, bits: bigint) => permissions.set(roleId, bits),
    /** What an overwrite of the panel channel allows a role from now on. */
    overwrite: (roleId: string, bits: bigint) => overwrites.set(roleId, bits),
  };
}

export type RolePanelWorld = ReturnType<typeof rolePanelWorld>;

/** Fresh shared state for a role panel test. */
export function resetRolePanels(db: Db) {
  container.db = db;
  container.logger = { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } as never;
  container.animationBusy?.clear();
  rolePanelCards.reset();
}

/** A posted panel in the panel channel offering `roles`; returns its number and message. */
export async function postedRolePanel(
  db: Db,
  options: Partial<RolePanelInput> & { roles?: string[] } = {},
) {
  const { roles = [roleIds.red, roleIds.blue], ...input } = options;
  const panel = createRolePanel(
    db,
    ids.guild,
    {
      channelId: ids.panelChannel,
      title: 'Colours',
      description: '',
      style: 'buttons',
      mode: 'any',
      ...input,
    },
    1,
  );
  if (panel === 'full') throw new Error('panel limit');
  for (const roleId of roles) {
    addRolePanelRole(db, {
      guildId: ids.guild,
      panelId: panel.id,
      roleId,
      label: `Role ${roleId.slice(-1)}`,
      emoji: null,
    });
  }
  await rolePanelCards.ensure(rolePanelKey(ids.guild, panel.id));
  const messageId = getRolePanel(db, ids.guild, panel.id)?.messageId;
  if (!messageId) throw new Error('the panel was not posted');
  return { panelId: panel.id, messageId };
}

/** A press on a panel's button. */
export function pressButton(
  client: Client,
  world: RolePanelWorld,
  userId: string,
  { panelId, messageId }: { panelId: number; messageId: string },
  roleId: string,
) {
  return {
    ...makeButton(client, {
      customId: encodeRolePanelId({ kind: 'button', guildId: ids.guild, panelId, roleId }),
      userId,
      guildId: ids.guild,
      messageId,
    }),
    guild: world.guild,
    deferReply: vi.fn(async () => undefined),
  };
}

/** A choice in a panel's menu. */
export function pressMenu(
  client: Client,
  world: RolePanelWorld,
  userId: string,
  { panelId, messageId }: { panelId: number; messageId: string },
  roleId: string,
) {
  return {
    ...makeSelect(client, {
      customId: encodeRolePanelId({ kind: 'menu', guildId: ids.guild, panelId }),
      userId,
      guildId: ids.guild,
      messageId,
      values: [roleId],
    }),
    guild: world.guild,
    deferReply: vi.fn(async () => undefined),
  };
}

/** `/rolepanels <group> <sub>` by the admin, or by `userId`. */
export function rolePanelCommand(
  client: Client,
  world: RolePanelWorld,
  path: string,
  options: Record<string, unknown> = {},
  userId: string = ids.admin,
) {
  const [subcommandGroup = '', subcommand = ''] = path.split(' ');
  return ticketCommand(
    client,
    world as never,
    { commandName: 'rolepanels', subcommandGroup, subcommand, options },
    { userId, permissions: allBits },
  );
}

/** Whether the request a stubbed role write stands for may still leave the queue. */
export function mayDispatch(action: 'add' | 'remove', userId: string, roleId: string) {
  const policy = container.moderationDispatch?.policy.getStore();
  const url = `https://discord.com/api/v10${Routes.guildMemberRole(ids.guild, userId, roleId)}`;
  return policy?.allow?.(url, action === 'add' ? 'PUT' : 'DELETE');
}
