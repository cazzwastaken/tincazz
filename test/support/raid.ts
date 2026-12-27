import {
  Collection,
  type IncidentActionsEditOptions,
  PermissionFlagsBits,
  REST,
  type RESTOptions,
  Routes,
} from 'discord.js';
import { vi } from 'vitest';
import type { Db } from '../../src/db/index.js';
import { moderationRequest } from '../../src/features/moderation/rest.js';
import { massBanConfirm, raidBanCommand } from '../../src/features/raid/index.js';
import { confirmButton, decodeConfirmId } from '../../src/features/ui/confirm.js';
import { cardButtons, cardText } from './card.js';
import { makeChatInput, makeUser } from './interaction.js';
import { makeModWorld, member, modIds } from './moderation.js';

const { guildId, actorId, botId } = modIds;

/** The nth user of a raid: a valid ID, not a member unless a test adds them. */
export const raider = (n: number) => String(300_000_000_000_000_000n + BigInt(n));
export const raiders = (count: number, from = 1) =>
  Array.from({ length: count }, (_, i) => raider(from + i));

/** Discord's JSON error answer. */
export const discordError = (code: number, status: number) =>
  Response.json({ code, message: 'Refused' }, { status });

interface BulkBanBody {
  user_ids: string[];
  delete_message_seconds: number;
}

/**
 * `makeModWorld` with what `/raid` uses. A bulk ban goes through a real REST client and the
 * no-retry wrapper to `transport`, so its dispatch check and retries are the bot's own; by default
 * Discord bans everyone who isn't banned.
 */
export function makeRaidWorld() {
  const world = makeModWorld();
  world.actor.permissions.add(PermissionFlagsBits.ManageGuild);
  world.bot.permissions.add(PermissionFlagsBits.ManageGuild);
  const members = new Collection(world.members);
  const banned = new Set<string>();

  const fetchOne = world.fetch;
  const fetchMembers = vi.fn(async (options: { user: string | string[]; force?: boolean }) => {
    const { user } = options;
    if (typeof user === 'string') {
      const found = members.get(user);
      if (found) return found;
      return fetchOne({ user, force: true });
    }
    return members.filter((_, id) => user.includes(id));
  });
  const fetchBans = vi.fn(async ({ after, limit }: { after: string; limit: number }) => {
    const rest = [...banned].filter((id) => BigInt(id) > BigInt(after));
    rest.sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1));
    return new Collection(rest.slice(0, limit).map((id) => [id, { user: { id } }]));
  });
  /** Discord's answer to the bulk ban. */
  const answer = vi.fn(async (body: BulkBanBody): Promise<Response> => {
    const banned_users = body.user_ids.filter((id) => !banned.has(id));
    for (const id of banned_users) banned.add(id);
    return Response.json({
      banned_users,
      failed_users: body.user_ids.filter((id) => !banned_users.includes(id)),
    });
  });
  const transport = vi.fn<RESTOptions['makeRequest']>(async (_url, options) =>
    answer(JSON.parse(String(options.body)) as BulkBanBody),
  );
  const rest = new REST({ makeRequest: moderationRequest(transport), offset: 0 }).setToken('test');
  const bulkBan = vi.fn(
    async (ids: string[], options: { reason: string; deleteMessageSeconds: number }) => {
      const result = (await rest.post(Routes.guildBulkBan(guildId), {
        body: { user_ids: ids, delete_message_seconds: options.deleteMessageSeconds },
        reason: options.reason,
      })) as { banned_users: string[]; failed_users: string[] };
      return { bannedUsers: result.banned_users, failedUsers: result.failed_users };
    },
  );
  const setIncidentActions = vi.fn(async (options: IncidentActionsEditOptions) => {
    const date = (value: unknown) => (value === null ? null : new Date(value as number));
    guild.incidentsData = {
      invitesDisabledUntil: date(options.invitesDisabledUntil),
      dmsDisabledUntil: date(options.dmsDisabledUntil),
    };
    return guild.incidentsData;
  });
  const guild = {
    ...world.guild,
    available: true,
    features: [] as string[],
    incidentsData: null as Record<string, Date | null> | null,
    members: { ...world.guild.members, fetch: fetchMembers, cache: members, bulkBan },
    bans: { ...world.guild.bans, fetch: fetchBans },
    setIncidentActions,
  };
  return {
    ...world,
    guild,
    members,
    banned,
    fetchMembers,
    fetchBans,
    answer,
    transport,
    setIncidentActions,
    /** Adds a member with a role at `position`. */
    join: (id: string, position = 1) => {
      const joined = member(id, position);
      members.set(id, joined);
      return joined;
    },
  };
}
export type RaidWorld = ReturnType<typeof makeRaidWorld>;

let nextInteraction = 0;

export function raidInput(
  { guild }: RaidWorld,
  options: Record<string, unknown>,
  userId: string = actorId,
) {
  return {
    ...makeChatInput({ user: makeUser(botId, true) } as never, {
      commandName: 'raid',
      userId,
      guild,
      guildId,
      options,
    }),
    id: String(400_000_000_000_000_000n + BigInt(++nextInteraction)),
    createdTimestamp: Date.now(),
  };
}

/** Runs `/raid ban` and returns the prompt (or refusal) and how to press its buttons. */
export async function raidBan(
  db: Db,
  world: RaidWorld,
  users: readonly string[] | string,
  options: Record<string, unknown> = {},
  userId: string = actorId,
) {
  const text = typeof users === 'string' ? users : users.join(' ');
  const interaction = raidInput(world, { users: text, ...options }, userId);
  await raidBanCommand(interaction as never, db);
  const payload = interaction.editReply.mock.calls[0]?.[0];
  const [confirmId] = cardButtons(payload);
  return {
    text: cardText(payload),
    asked: confirmId !== undefined,
    token: interaction.id,
    async confirm(): Promise<string> {
      const id = decodeConfirmId(confirmId ?? '');
      if (!id) throw new Error(`no prompt: ${cardText(payload)}`);
      const button = {
        client: { user: makeUser(botId, true) },
        user: makeUser(userId),
        guild: world.guild,
        guildId,
        inCachedGuild: () => true,
        reply: vi.fn(async (_payload: unknown) => undefined),
        update: vi.fn(async (_payload: unknown) => undefined),
        deferUpdate: vi.fn(async () => undefined),
        editReply: vi.fn(async (_payload: unknown) => undefined),
      };
      await confirmButton(button as never, id, [massBanConfirm] as never, db);
      const calls = [button.reply, button.update, button.editReply].flatMap((fn) => fn.mock.calls);
      return cardText(calls[0]?.[0]);
    },
  };
}
