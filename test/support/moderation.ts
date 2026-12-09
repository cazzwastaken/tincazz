import {
  type BanOptions,
  DiscordAPIError,
  PermissionFlagsBits,
  PermissionsBitField,
  RESTJSONErrorCodes,
} from 'discord.js';
import { vi } from 'vitest';
import type { createClient } from '../../src/client.js';
import type { ModerationCommand } from '../../src/features/moderation/index.js';
import { makeUser } from './interaction.js';

/** The moderation command piece for a command name, e.g. `warn` or `revoke-warning`. */
export function moderationCommand(
  client: ReturnType<typeof createClient>,
  name: string,
): ModerationCommand {
  const piece = client.stores.get('commands').get(name);
  if (!piece) throw new Error(`Sapphire did not load /${name}`);
  return piece as ModerationCommand;
}

/** Opens the "Mod history" user menu, the same way the context menu command does. */
export function openHistoryMenu(
  client: ReturnType<typeof createClient>,
  interaction: unknown,
): Promise<unknown> {
  const command = client.stores.get('commands').get('history') as {
    contextMenuRun?: (interaction: never) => Promise<unknown>;
  };
  if (!command?.contextMenuRun) throw new Error('Sapphire did not load the Mod history menu');
  return command.contextMenuRun(interaction as never);
}

/** The IDs of the moderation test server and its people. */
export const modIds = {
  guildId: '100000000000000001',
  actorId: '100000000000000002',
  targetId: '100000000000000003',
  botId: '100000000000000004',
  ownerId: '100000000000000005',
} as const;
const { guildId, actorId, targetId, botId, ownerId } = modIds;
const { Administrator, BanMembers, KickMembers, ManageMessages, ModerateMembers } =
  PermissionFlagsBits;

export function apiError(code: RESTJSONErrorCodes, status: number) {
  return new DiscordAPIError({ code, message: 'Test denial' }, code, status, 'GET', '/test', {});
}

/** A guild member stub with a role position, permissions and spied moderation calls. */
export function member(id: string, position: number, bits = 0n) {
  const self = {
    id,
    communicationDisabledUntilTimestamp: null as number | null,
    user: makeUser(id, id === botId),
    permissions: new PermissionsBitField(bits),
    roles: {
      highest: {
        position,
        comparePositionTo: (other: { position: number }) => position - other.position,
      },
    },
    ban: vi.fn(async (_options: BanOptions) => undefined),
    kick: vi.fn(async (_reason: string) => undefined),
    disableCommunicationUntil: vi.fn(async (expires: number | null, _reason: string) => {
      self.communicationDisabledUntilTimestamp = expires;
      return undefined;
    }),
    send: vi.fn(async (_options: { content: string }) => undefined),
  };
  return self;
}

/** A server with a staff member, a target, the bot and the owner, fetched over a stubbed REST. */
export function makeModWorld() {
  const actor = member(actorId, 8, ManageMessages | KickMembers | BanMembers | ModerateMembers);
  const target = member(targetId, 2);
  const bot = member(botId, 10, KickMembers | BanMembers | ModerateMembers);
  const members = new Map(
    [actor, target, bot, member(ownerId, 1, Administrator)].map((m) => [m.id, m]),
  );
  const fetch = vi.fn(async ({ user }: { user: string; force: boolean }) => {
    const found = members.get(user);
    if (!found) throw apiError(RESTJSONErrorCodes.UnknownMember, 404);
    return found;
  });
  const banById = vi.fn(async (_user: string, _options: BanOptions) => undefined);
  const unban = vi.fn(async (_user: string, _reason: string) => undefined);
  const fetchBan = vi.fn(async (_options: { user: string; force: boolean }): Promise<unknown> => {
    throw apiError(RESTJSONErrorCodes.UnknownBan, 404);
  });
  const guild = {
    id: guildId,
    name: 'Test Server',
    ownerId: ownerId as string,
    members: { fetch, me: member(botId, 10, Administrator) },
    bans: { create: banById, remove: unban, fetch: fetchBan },
    fetch: vi.fn(async () => undefined),
  };
  return { actor, target, bot, members, fetch, banById, unban, fetchBan, guild };
}
