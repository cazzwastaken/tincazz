import { EventEmitter, once } from 'node:events';
import { container } from '@sapphire/framework';
import {
  AuditLogEvent,
  DiscordAPIError,
  HTTPError,
  MessageFlags,
  PermissionFlagsBits,
  PermissionsBitField,
  REST,
  RESTJSONErrorCodes,
  type RESTOptions,
  Routes,
  SlashCommandBuilder,
  SnowflakeUtil,
} from 'discord.js';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import { closeDatabase } from '../src/db/index.js';
import { beginQuarantine } from '../src/features/antinuke/store.js';
import { serverOnly } from '../src/features/install/index.js';
import { userText } from '../src/features/moderation/case-views.js';
import {
  getCase,
  historyPageSize,
  listCases,
  reserveCase,
} from '../src/features/moderation/cases.js';
import { decodeHistoryId } from '../src/features/moderation/custom-ids.js';
import { historyButton } from '../src/features/moderation/member-command.js';
import { memberLimits } from '../src/features/moderation/member-inputs.js';
import { isOwnBanPurge } from '../src/features/moderation/own-deletes.js';
import { recoverPendingCases } from '../src/features/moderation/recovery.js';
import { moderationRequest } from '../src/features/moderation/rest.js';
import { startTempBanTimer } from '../src/features/moderation/temp-ban-timer.js';
import {
  countTempBans,
  getTempBan,
  onBanAudit,
  removeTempBan,
  setTempBan,
} from '../src/features/moderation/temp-bans.js';
import { setLogChannel, setModerationDmDefaults } from '../src/features/settings/store.js';
import { cardButtons, cardText } from './support/card.js';
import { testDatabase } from './support/db.js';
import { testEnv } from './support/env.js';
import { makeChatInput, makeUser } from './support/interaction.js';
import {
  apiError,
  makeModWorld,
  member,
  moderationCommand,
  openHistoryMenu,
} from './support/moderation.js';

const guildId = '100000000000000001';
const actorId = '100000000000000002';
const targetId = '100000000000000003';
const botId = '100000000000000004';
const ownerId = '100000000000000005';
const absentId = '100000000000000006';
const logChannelId = '100000000000000007';
const otherGuildId = '100000000000000008';
const { Administrator, BanMembers, KickMembers, ManageMessages, ModerateMembers } =
  PermissionFlagsBits;
const day = 24 * 60 * 60 * 1000;

let client: ReturnType<typeof createClient>;
let world: ReturnType<typeof makeWorld>;
let nextInteraction = 0;

const makeWorld = makeModWorld;

beforeAll(async () => {
  client = createClient(testEnv);
  await client.stores.load();
});

beforeEach(() => {
  container.db = testDatabase();
  world = makeWorld();
});

afterEach(() => {
  client.channels.cache.delete(logChannelId);
  closeDatabase(container.db);
  vi.restoreAllMocks();
});

type RunOptions = { interactionId?: string; caller?: string };
function makeInteraction(
  action: string,
  options: Record<string, unknown> = {},
  {
    interactionId = SnowflakeUtil.generate({ timestamp: Date.now() }).toString(),
    caller = actorId,
  }: RunOptions = {},
) {
  return {
    ...makeChatInput(client, {
      commandName: action,
      userId: caller,
      guild: world.guild,
      guildId,
      options,
    }),
    id: interactionId,
    client: { user: makeUser(botId, true) },
  };
}

async function run(
  action: string,
  options?: Record<string, unknown>,
  extras?: RunOptions,
): Promise<string> {
  const interaction = makeInteraction(action, options, extras);
  await moderationCommand(client, action).chatInputRun(interaction as never);
  expect(interaction.deferReply).toHaveBeenCalledExactlyOnceWith({ flags: MessageFlags.Ephemeral });
  expect(interaction.reply).not.toHaveBeenCalled();
  expect(interaction.editReply).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ allowedMentions: { parse: [] } }),
  );
  lastPayload = interaction.editReply.mock.calls[0]?.[0];
  return cardText(lastPayload);
}

let lastPayload: { content?: string | null; components?: readonly unknown[] } = {};

/** The custom IDs of the last reply's buttons, enabled ones only. */
function buttons(): string[] {
  return cardButtons(lastPayload);
}

/** Presses a history button as `caller`, returning the updated text. */
async function pressHistory(customId: string, caller = actorId): Promise<string> {
  const id = decodeHistoryId(customId);
  if (!id) throw new Error(`Not a history button: ${customId}`);
  const editReply = vi.fn(
    async (_body: { content: string | null; components?: unknown[]; embeds?: unknown[] }) =>
      undefined,
  );
  const interaction = {
    id: String(++nextInteraction),
    guild: world.guild,
    guildId,
    user: makeUser(caller),
    deferUpdate: vi.fn(async () => undefined),
    editReply,
  };
  await historyButton(interaction as never, container.db, id);
  expect(interaction.deferUpdate).toHaveBeenCalledOnce();
  expect(editReply).toHaveBeenCalledWith(expect.objectContaining({ content: null, embeds: [] }));
  lastPayload = editReply.mock.calls[0]?.[0] ?? {};
  return cardText(lastPayload);
}

function records(id = targetId) {
  return listCases(container.db, guildId, id);
}

const user = makeUser(targetId);
const who = userText(targetId);

describe('moderation command permissions', () => {
  it('registers every moderation command with its own permission mask', () => {
    const masks: Record<string, string> = {
      warn: ManageMessages.toString(),
      'revoke-warning': ManageMessages.toString(),
      note: ManageMessages.toString(),
      kick: KickMembers.toString(),
      ban: BanMembers.toString(),
      unban: BanMembers.toString(),
      timeout: ModerateMembers.toString(),
      untimeout: ModerateMembers.toString(),
      case: ManageMessages.toString(),
      'edit-case': ManageMessages.toString(),
      history: ManageMessages.toString(),
      purge: ManageMessages.toString(),
      slowmode: PermissionFlagsBits.ManageChannels.toString(),
      lock: PermissionFlagsBits.ManageRoles.toString(),
      unlock: PermissionFlagsBits.ManageRoles.toString(),
    };
    for (const [name, mask] of Object.entries(masks)) {
      const builder = new SlashCommandBuilder();
      moderationCommand(client, name).registerApplicationCommands?.({
        registerChatInputCommand: (build: (value: SlashCommandBuilder) => void) => build(builder),
        registerContextMenuCommand: () => undefined,
      } as never);
      const data = builder.toJSON();
      expect(data.name, name).toBe(name);
      expect(data.default_member_permissions, name).toBe(mask);
    }
  });

  it('registers the staff commands as server-only slash commands with a prefix form', () => {
    for (const name of [
      'warn',
      'revoke-warning',
      'note',
      'kick',
      'ban',
      'unban',
      'timeout',
      'untimeout',
      'case',
      'edit-case',
      'history',
      'purge',
      'slowmode',
      'lock',
      'unlock',
    ]) {
      const builder = new SlashCommandBuilder();
      const command = moderationCommand(client, name);
      command.registerApplicationCommands?.({
        registerChatInputCommand: (build: (value: SlashCommandBuilder) => void) => build(builder),
        registerContextMenuCommand: () => undefined,
      } as never);
      const data = builder.toJSON();
      expect(data.integration_types, name).toEqual(serverOnly.integrationTypes);
      expect(data.contexts, name).toEqual(serverOnly.contexts);
      // Every one of them has a `?` form beside the slash command, and none of them is a group.
      expect(command.messageRun, name).toBeTypeOf('function');
      expect(
        (data.options ?? []).some((option) => 'options' in option),
        name,
      ).toBe(false);
    }
  });

  it('offers ban message deletion as choices and names the revoked case `case`', () => {
    const ban = new SlashCommandBuilder();
    moderationCommand(client, 'ban').registerApplicationCommands?.({
      registerChatInputCommand: (build: (value: SlashCommandBuilder) => void) => build(ban),
      registerContextMenuCommand: () => undefined,
    } as never);
    const banOptions = ban.toJSON().options as unknown as {
      name: string;
      choices?: { name: string; value: number }[];
    }[];
    expect(banOptions.find((entry) => entry.name === 'delete-hours')?.choices).toEqual([
      { name: 'Don’t delete any', value: 0 },
      { name: 'Last hour', value: 1 },
      { name: 'Last 24 hours', value: 24 },
      { name: 'Last 7 days', value: 168 },
    ]);

    const revoke = new SlashCommandBuilder();
    moderationCommand(client, 'revoke-warning').registerApplicationCommands?.({
      registerChatInputCommand: (build: (value: SlashCommandBuilder) => void) => build(revoke),
      registerContextMenuCommand: () => undefined,
    } as never);
    const revokeOptions = (revoke.toJSON().options ?? []) as unknown as { name: string }[];
    expect(revokeOptions.map((entry) => entry.name)).toEqual(['case', 'reason']);

    const one = new SlashCommandBuilder();
    moderationCommand(client, 'case').registerApplicationCommands?.({
      registerChatInputCommand: (build: (value: SlashCommandBuilder) => void) => build(one),
      registerContextMenuCommand: () => undefined,
    } as never);
    const caseOptions = (one.toJSON().options ?? []) as unknown as { name: string }[];
    expect(caseOptions.map((entry) => entry.name)).toEqual(['id']);
  });

  it('lets a Kick Members-only actor kick and uses fresh authority and target facts', async () => {
    world.actor.permissions = new PermissionsBitField(KickMembers);
    world.bot.permissions = new PermissionsBitField(KickMembers);
    expect(await run('kick', { user, reason: 'Raid' })).toContain(`Case #1: Kicked ${who}.`);
    expect(world.guild.fetch).toHaveBeenCalled();
    for (const id of [actorId, botId, targetId]) {
      expect(world.fetch).toHaveBeenCalledWith({ user: id, force: true });
    }
    expect(world.target.kick).toHaveBeenCalledExactlyOnceWith(`Tincazz case #1 (${actorId}): Raid`);
    expect(records().map(({ action, status }) => [action, status])).toEqual([['kick', 'applied']]);
  });

  it('does not trust channel permissions or a stale bot member', async () => {
    world.actor.permissions = new PermissionsBitField(ManageMessages);
    expect(await run('kick', { user })).toContain('You need **Kick Members**');
    world.actor.permissions = new PermissionsBitField(KickMembers);
    world.bot.permissions = new PermissionsBitField(0n);
    expect(await run('kick', { user })).toContain('I need **Kick Members**');
    expect(world.target.kick).not.toHaveBeenCalled();
    expect(records()).toEqual([]);
  });

  it.each([
    [actorId, 'yourself'],
    [ownerId, 'the server owner'],
    [botId, 'this bot'],
  ])('does not let a moderator target %s', async (id, rejection) => {
    expect(await run('ban', { 'user-id': id })).toContain(`can't target ${rejection}`);
    expect(world.banById).not.toHaveBeenCalled();
    expect(records(id)).toEqual([]);
  });

  it('enforces caller and bot hierarchy independently, including for an administrator', async () => {
    world.actor.permissions = new PermissionsBitField(Administrator);
    world.members.set(targetId, member(targetId, 8));
    expect(await run('kick', { user })).toContain('at or above yours');
    world.members.set(actorId, member(actorId, 11, Administrator));
    world.members.set(targetId, member(targetId, 10));
    expect(await run('kick', { user })).toContain('at or above mine');
    expect(records()).toEqual([]);
  });

  it('lets the owner bypass only their own hierarchy', async () => {
    expect(await run('kick', { user }, { caller: ownerId })).toContain(`Kicked ${who}.`);
    const high = member(targetId, 11);
    world.members.set(targetId, high);
    expect(await run('kick', { user }, { caller: ownerId })).toContain('at or above mine');
    expect(high.kick).not.toHaveBeenCalled();
  });

  it('rechecks the current guild owner before taking an action', async () => {
    world.guild.fetch.mockImplementationOnce(async () => {
      world.guild.ownerId = targetId;
    });
    expect(await run('kick', { user })).toContain("can't target the server owner");
    expect(world.target.kick).not.toHaveBeenCalled();
  });
});

describe('staff native actions', () => {
  it.each([
    [
      'staff permission',
      () => world.members.set(actorId, member(actorId, 8, ManageMessages)),
      'You need **Kick Members**',
    ],
    [
      'target hierarchy',
      () => world.members.set(targetId, member(targetId, 9)),
      'highest role is at or above yours',
    ],
    [
      'quarantine eligibility',
      () =>
        beginQuarantine(container.db, { guildId, userId: actorId, roleIds: [], now: Date.now() }),
      'Anti-nuke quarantined you',
    ],
  ] as const)(
    'refuses a kick when %s changes during its pre-action DM',
    async (_change, invalidate, text) => {
      world.target.send.mockImplementationOnce(async () => {
        invalidate();
        return undefined;
      });
      const receipt = await run('kick', { user });
      expect(receipt).toContain(text);
      expect(receipt).toContain('Case #1 (**failed**)');
      expect(receipt).toContain('already been sent the DM');
      expect(world.target.kick).not.toHaveBeenCalled();
      expect(world.members.get(targetId)?.kick).not.toHaveBeenCalled();
      expect(records()).toMatchObject([{ status: 'failed' }]);
    },
  );

  it('does not retry a rate-limited native write after staff leaves', async () => {
    const transport = vi.fn<RESTOptions['makeRequest']>().mockImplementationOnce(async () => {
      world.members.delete(actorId);
      return new Response(null, { status: 429, headers: { 'Retry-After': '0.001' } });
    });
    transport.mockResolvedValue(new Response(null, { status: 204 }));
    const rest = new REST({ makeRequest: moderationRequest(transport), offset: 0 }).setToken(
      'test',
    );
    Object.assign(world.guild, { available: true });
    Object.assign(world.guild.members, { cache: world.members });
    world.target.kick.mockImplementationOnce(async (reason) => {
      await rest.delete(Routes.guildMember(guildId, targetId), { reason });
      return undefined;
    });
    expect(await run('kick', { user, notify: false })).toContain('Case #1 (**failed**)');
    expect(transport).toHaveBeenCalledOnce();
    expect(records()).toMatchObject([{ status: 'failed' }]);
  });

  it('preserves messages by default and only uses the requested bounded deletion', async () => {
    world.actor.permissions = new PermissionsBitField(BanMembers);
    world.bot.permissions = new PermissionsBitField(BanMembers);
    expect(await run('ban', { user })).toContain('Banned <@');
    expect(world.target.ban).toHaveBeenCalledWith({
      deleteMessageSeconds: 0,
      reason: expect.stringContaining('case #1'),
    });
    expect(await run('ban', { user, 'delete-hours': 169 })).toContain('Pick one of the choices');
    expect(await run('ban', { user, 'delete-hours': 2 })).toContain('Pick one of the choices');
    // "Don't delete any" is an explicit 0: nothing is wiped and nothing is marked.
    expect(await run('ban', { 'user-id': absentId, 'delete-hours': 0 })).toContain('Banned <@');
    expect(world.banById).toHaveBeenLastCalledWith(absentId, {
      deleteMessageSeconds: 0,
      reason: expect.stringContaining('case #'),
    });
    expect(isOwnBanPurge(guildId, absentId)).toBe(false);
    expect(await run('ban', { user, 'user-id': absentId })).toContain('not both');
    expect(world.target.ban).toHaveBeenCalledOnce();
    expect(await run('ban', { 'user-id': targetId, 'delete-hours': 168 })).toContain('Banned <@');
    expect(world.target.ban).toHaveBeenLastCalledWith({
      deleteMessageSeconds: 604_800,
      reason: expect.stringContaining('case #3'),
    });
    expect(world.banById).toHaveBeenCalledOnce();
  });

  it('marks a requested message deletion as the bot’s own before the ban request', async () => {
    const seen: boolean[] = [];
    world.banById.mockImplementation(async (id) => {
      seen.push(isOwnBanPurge(guildId, id));
      return undefined;
    });
    await run('ban', { 'user-id': '100000000000000009' });
    await run('ban', { 'user-id': absentId, 'delete-hours': 1 });
    expect(seen).toEqual([false, true]);
  });

  it('clears the deletion marker when Discord refuses the ban, and keeps it when unsure', async () => {
    const refusedId = '100000000000000010';
    const unsureId = '100000000000000011';
    world.banById.mockImplementationOnce(async () => {
      throw apiError(RESTJSONErrorCodes.MissingPermissions, 403);
    });
    expect(await run('ban', { 'user-id': refusedId, 'delete-hours': 1 })).toContain('failed');
    expect(isOwnBanPurge(guildId, refusedId)).toBe(false);
    world.banById.mockImplementationOnce(async () => {
      throw new Error('socket hang up');
    });
    expect(await run('ban', { 'user-id': unsureId, 'delete-hours': 1 })).toContain('unconfirmed');
    expect(isOwnBanPurge(guildId, unsureId)).toBe(true);
  });

  it('allows ID-only operations when Discord confirms the user is absent', async () => {
    expect(await run('ban', { 'user-id': absentId })).toContain('Banned <@');
    expect(world.fetch).toHaveBeenCalledWith({ user: absentId, force: true });
    expect(world.banById).toHaveBeenCalledExactlyOnceWith(absentId, {
      deleteMessageSeconds: 0,
      reason: expect.stringContaining('case #1'),
    });
    expect(await run('unban', { 'user-id': absentId })).toContain(
      `Unbanned ${userText(absentId)}.`,
    );
    expect(world.unban).toHaveBeenCalledExactlyOnceWith(
      absentId,
      expect.stringContaining('case #2'),
    );
    const absent = await run('ban', { user: makeUser(absentId), notify: true });
    expect(absent).toContain('No DM was sent');
  });

  it('warns and notes a user who left, by selection or ID, without a DM', async () => {
    const departed = makeUser(absentId);
    expect(await run('warn', { user: departed, reason: 'Spam' })).toBe(
      `Case #1: Warned ${userText(absentId)}.`,
    );
    expect(await run('note', { 'user-id': absentId, text: 'Alt account' })).toBe(
      `Case #2: Added a staff note for ${userText(absentId)}.`,
    );
    expect(await run('warn', { 'user-id': absentId, reason: 'Spam', notify: true })).toContain(
      'No DM was sent',
    );
    expect(await run('warn', { user: departed, 'user-id': absentId, reason: 'x' })).toContain(
      'not both',
    );
    expect(await run('note', { text: 'x' })).toContain('Choose a user');
    expect(records(absentId).map(({ action }) => action)).toEqual(['warn', 'note', 'warn']);
    // A current member is still checked against the moderator's hierarchy.
    world.members.set(targetId, member(targetId, 9));
    expect(await run('warn', { 'user-id': targetId, reason: 'Spam' })).toContain('at or above');
  });

  it.each(['ban', 'unban'])('does not treat an API failure as absence for %s', async (action) => {
    const original = world.fetch.getMockImplementation();
    world.fetch.mockImplementation(async (request) => {
      if (request.user === absentId) throw apiError(RESTJSONErrorCodes.UnknownUser, 404);
      if (!original) throw new Error('Missing fixture fetch');
      return original(request);
    });
    expect(await run(action, { 'user-id': absentId })).toContain("couldn't verify");
    expect(world.banById).not.toHaveBeenCalled();
    expect(world.unban).not.toHaveBeenCalled();
    expect(records(absentId)).toEqual([]);
  });

  it('records a Discord rejection for an absent user with no ban', async () => {
    world.unban.mockRejectedValueOnce(apiError(RESTJSONErrorCodes.UnknownBan, 404));
    expect(await run('unban', { 'user-id': absentId })).toContain('this user is not banned');
    expect(records(absentId)).toMatchObject([{ action: 'unban', status: 'failed' }]);
  });

  it('uses the same expiry in the Discord request and history, limits duration, and clears it', async () => {
    world.actor.permissions = new PermissionsBitField(ModerateMembers);
    world.bot.permissions = new PermissionsBitField(ModerateMembers);
    expect(await run('timeout', { user, duration: '29d' })).toContain(
      'between 1 minute and 28 days',
    );
    expect(world.target.disableCommunicationUntil).not.toHaveBeenCalled();
    const now = 1_800_000_000_000;
    vi.spyOn(Date, 'now').mockReturnValue(now);
    expect(await run('timeout', { user, duration: '28d' })).toContain(`Timed out ${who}.`);
    expect(world.target.disableCommunicationUntil).toHaveBeenCalledExactlyOnceWith(
      now + 28 * day,
      expect.stringContaining('case #1'),
    );
    expect(records()).toMatchObject([{ expiresAt: now + 28 * day, status: 'applied' }]);
    expect(await run('untimeout', { user })).toContain(`Removed the timeout for ${who}.`);
    expect(world.target.disableCommunicationUntil).toHaveBeenLastCalledWith(
      null,
      expect.stringContaining('case #2'),
    );
  });

  it('refuses every member write while the bot itself is timed out, before a case or DM', async () => {
    world.bot.communicationDisabledUntilTimestamp = Date.now() + day;
    for (const [action, options] of [
      ['kick', { user, notify: true }],
      ['ban', { user, notify: true }],
      ['timeout', { user, duration: '5m', notify: true }],
      ['warn', { user, reason: 'Spam', notify: true }],
      ['note', { user, text: 'Watch' }],
    ] as const) {
      expect(await run(action, options)).toContain("I'm timed out");
    }
    expect(world.target.kick).not.toHaveBeenCalled();
    expect(world.target.ban).not.toHaveBeenCalled();
    expect(world.target.disableCommunicationUntil).not.toHaveBeenCalled();
    expect(world.target.send).not.toHaveBeenCalled();
    expect(records()).toEqual([]);
    world.bot.communicationDisabledUntilTimestamp = Date.now() - 1;
    expect(await run('kick', { user })).toContain(`Kicked ${who}.`);
  });

  it('refuses to ban an already-banned user without a case or DM', async () => {
    world.fetchBan.mockResolvedValue({ user: makeUser(absentId) });
    expect(await run('ban', { 'user-id': absentId })).toContain('already banned');
    expect(await run('ban', { user, notify: true })).toContain('already banned');
    expect(world.fetchBan).toHaveBeenCalledWith({ user: absentId, force: true });
    expect(world.banById).not.toHaveBeenCalled();
    expect(world.target.ban).not.toHaveBeenCalled();
    expect(world.target.send).not.toHaveBeenCalled();
    expect(records(absentId)).toEqual([]);
    expect(records()).toEqual([]);
  });

  it('refuses a ban when Discord cannot say whether the user is already banned', async () => {
    world.fetchBan.mockRejectedValue(apiError(RESTJSONErrorCodes.MissingPermissions, 403));
    expect(await run('ban', { 'user-id': absentId })).toContain("couldn't check");
    world.fetchBan.mockRejectedValue(new Error('Connection reset'));
    expect(await run('ban', { user })).toContain("couldn't check");
    expect(world.banById).not.toHaveBeenCalled();
    expect(world.target.ban).not.toHaveBeenCalled();
    expect(records(absentId)).toEqual([]);
    expect(records()).toEqual([]);
  });

  it('refuses to remove a timeout from a member who is not timed out, without a case', async () => {
    expect(await run('untimeout', { user })).toContain('not timed out');
    world.target.communicationDisabledUntilTimestamp = Date.now() - 1;
    expect(await run('untimeout', { user })).toContain('not timed out');
    expect(world.target.disableCommunicationUntil).not.toHaveBeenCalled();
    expect(records()).toEqual([]);
  });

  it('protects administrators from timeouts even when both hierarchies pass', async () => {
    const admin = member(targetId, 2, Administrator);
    world.members.set(targetId, admin);
    expect(await run('timeout', { user, duration: '10m' })).toContain("doesn't allow timeouts");
    expect(admin.disableCommunicationUntil).not.toHaveBeenCalled();
    expect(records()).toEqual([]);
  });
});

describe('staff timed bans', () => {
  const now = 1_800_000_000_000;
  const at = (ms: number) => `<t:${Math.floor(ms / 1000)}:f>`;
  const row = (id = targetId) => getTempBan(container.db, guildId, id);
  const banned = (reason: string | null) =>
    world.fetchBan.mockResolvedValue({ user: makeUser(targetId), reason });
  const audit = (action: AuditLogEvent, at: number, executor = actorId, reason?: string | null) =>
    onBanAudit(
      container.db,
      {
        guild_id: guildId,
        id: SnowflakeUtil.generate({ timestamp: at }).toString(),
        action_type: action,
        user_id: executor,
        target_id: targetId,
        reason,
      },
      botId,
    );

  function holdBanAt(stage: 'dm' | 'write') {
    const discord = new EventEmitter();
    const started = once(discord, 'started');
    const resume = once(discord, 'resume');
    const call = stage === 'dm' ? world.target.send : world.target.ban;
    call.mockImplementationOnce(async () => {
      discord.emit('started');
      await resume;
      return undefined;
    });
    return { started, release: () => discord.emit('resume') };
  }

  beforeEach(() => {
    vi.spyOn(Date, 'now').mockReturnValue(now);
  });

  it('bans for a duration, records the expiry, and says when it ends in the reply and DM', async () => {
    const reply = await run('ban', { user, duration: '7d', reason: 'Raid' });
    expect(reply).toBe(`Case #1: Banned ${who} until ${at(now + 7 * day)}. DM sent.`);
    expect(records()).toMatchObject([
      { action: 'ban', status: 'applied', expiresAt: now + 7 * day },
    ]);
    const reason = world.target.ban.mock.calls[0]?.[0].reason;
    expect(row()).toMatchObject({ caseId: 1, expiresAt: now + 7 * day, banReason: reason });
    expect(cardText(world.target.send.mock.calls[0]?.[0])).toContain(
      `You are being banned from **Test Server** until ${at(now + 7 * day)}.`,
    );
    expect(await run('ban', { 'user-id': absentId, duration: '366d' })).toContain(
      'between 1 minute and 365 days',
    );
    expect(records(absentId)).toEqual([]);
  });

  it('keeps a pending expiry through a third-party ban and unban during the pre-ban DM', async () => {
    const dm = holdBanAt('dm');
    const ban = run('ban', { user, duration: '1d' });
    // Discord's clock is ahead of the bot's.
    const discordNow = now + 2_000;
    await dm.started;
    try {
      expect(records()).toMatchObject([{ action: 'ban', status: 'pending' }]);
      expect(row()?.expiresAt).toBe(now + day);
      vi.mocked(Date.now).mockReturnValue(now + 3);
      audit(AuditLogEvent.MemberBanAdd, discordNow + 1);
      audit(AuditLogEvent.MemberBanRemove, discordNow + 2);
      expect(world.target.ban).not.toHaveBeenCalled();
      expect(row()?.expiresAt).toBe(now + day);
    } finally {
      dm.release();
    }
    expect(await ban).toContain(`until ${at(now + day)}`);
    expect(world.target.ban).toHaveBeenCalledOnce();
    expect(row()).toMatchObject({ caseId: 1, expiresAt: now + day, confirmedAt: now + 3 });
    // The old reports may also get to the gateway late.
    audit(AuditLogEvent.MemberBanRemove, discordNow + 2);
    expect(row()?.expiresAt).toBe(now + day);
    audit(
      AuditLogEvent.MemberBanAdd,
      discordNow + 3,
      botId,
      world.target.ban.mock.calls[0]?.[0].reason,
    );
    audit(AuditLogEvent.MemberBanRemove, discordNow + 4);
    expect(row()).toBeUndefined();
  });

  it.each([
    { later: false, skew: 0 },
    { later: true, skew: 0 },
    { later: true, skew: 2_000 },
  ])(
    'reconciles out-of-order audit changes during the ban write (later: $later, skew: $skew)',
    async ({ later, skew }) => {
      const write = holdBanAt('write');
      const ban = run('ban', { user, duration: '1d' });
      await write.started;
      try {
        const reason = world.target.ban.mock.calls[0]?.[0].reason ?? null;
        vi.mocked(Date.now).mockReturnValue(now + 5);
        audit(AuditLogEvent.MemberBanAdd, now - skew + (later ? 4 : 1), actorId, reason);
        audit(AuditLogEvent.MemberBanAdd, now - skew + 3, botId, reason);
        expect(row()?.expiresAt).toBe(now + day);
      } finally {
        write.release();
      }
      const receipt = await ban;
      if (later) {
        expect(receipt).toContain(
          'the ban changed during the request. No automatic unban is scheduled.',
        );
        expect(receipt).not.toContain(`until ${at(now + day)}`);
      } else {
        expect(receipt).toContain(`until ${at(now + day)}`);
      }
      expect(records()).toMatchObject([{ action: 'ban', status: 'applied' }]);
      expect(row()?.expiresAt).toBe(later ? undefined : now + day);
    },
  );

  it('leaves the case unconfirmed after recovery if saving its expiry confirmation failed', async () => {
    container.db.$client.exec(`
      CREATE TRIGGER fail_timed_ban_confirmation
      BEFORE UPDATE OF confirmed_at ON moderation_temp_bans
      BEGIN SELECT RAISE(ABORT, 'simulated confirmation failure'); END;
    `);
    const options = { user, duration: '1d' };
    const replay = { interactionId: 'timed-ban' };
    expect(await run('ban', options, replay)).toContain("couldn't save the result of case #1");
    expect(row()).toMatchObject({ caseId: 1, confirmedAt: null });
    recoverPendingCases(container.db);
    expect(await run('ban', options, replay)).toContain('already has case #1 (**unconfirmed**)');
    expect(world.target.ban).toHaveBeenCalledOnce();
    expect(world.target.send).toHaveBeenCalledOnce();
  });

  it('forgets the expiry of a refused ban and keeps it for an unconfirmed one', async () => {
    world.banById.mockRejectedValueOnce(apiError(RESTJSONErrorCodes.MissingPermissions, 403));
    expect(await run('ban', { 'user-id': absentId, duration: '1h' })).toContain('failed');
    expect(row(absentId)).toBeUndefined();
    world.banById.mockRejectedValueOnce(new Error('socket hang up'));
    expect(await run('ban', { 'user-id': absentId, duration: '1h' })).toContain('unconfirmed');
    // The expiry checks that the ban exists before lifting it, so keeping the row is safe.
    expect(row(absentId)).toMatchObject({ caseId: 2, expiresAt: now + 3_600_000 });
  });

  it('does not adopt a ban when staff loses Ban Members during the ban read', async () => {
    world.members.delete(targetId);
    world.fetchBan.mockImplementationOnce(async () => {
      world.members.set(actorId, member(actorId, 8, ManageMessages));
      return { reason: 'Spam bot' };
    });
    expect(await run('ban', { 'user-id': targetId, duration: '2w' })).toContain(
      'You need **Ban Members**',
    );
    expect(records()).toEqual([]);
    expect(row()).toBeUndefined();
  });

  it('does not send a timed ban after its read finds no ban but the moderator has left', async () => {
    world.fetchBan.mockImplementationOnce(async () => {
      world.members.delete(actorId);
      throw apiError(RESTJSONErrorCodes.UnknownBan, 404);
    });
    const result = await run('ban', { user, duration: '1d', notify: false });
    expect(result).toContain('Case #1 (**failed**)');
    expect(world.target.ban).not.toHaveBeenCalled();
    expect(row()).toBeUndefined();
  });

  it('makes a permanent ban timed without a new ban, and says it was permanent', async () => {
    world.members.delete(targetId);
    banned('Spam bot');
    const reply = await run('ban', { 'user-id': targetId, duration: '2w' });
    expect(reply).toBe(
      `Case #1: ${who} was already banned permanently. That ban now ends ${at(now + 14 * day)}; no new ban was sent.`,
    );
    expect(world.banById).not.toHaveBeenCalled();
    expect(records()).toMatchObject([
      { action: 'ban', status: 'applied', expiresAt: now + 14 * day },
    ]);
    expect(row()).toMatchObject({ caseId: 1, banReason: 'Spam bot', provenance: 'adopted' });
  });

  it('replaces or removes the expiry of a timed ban, each with a case', async () => {
    await run('ban', { user, duration: '1d' });
    world.members.delete(targetId);
    banned(world.target.ban.mock.calls[0]?.[0].reason ?? null);
    vi.mocked(Date.now).mockReturnValue(now + 10);
    expect(await run('ban', { 'user-id': targetId, duration: '3d' })).toBe(
      `Case #2: The ban on ${who} now ends ${at(now + 10 + 3 * day)} instead of ${at(now + day)}; no new ban was sent.`,
    );
    expect(row()).toMatchObject({
      caseId: 2,
      expiresAt: now + 10 + 3 * day,
      provenance: 'written',
      auditSince: now,
      confirmedAt: now,
    });
    expect(await run('ban', { 'user-id': targetId })).toBe(
      `Case #3: The ban on ${who} is now permanent; it no longer ends ${at(now + 10 + 3 * day)}. No new ban was sent.`,
    );
    expect(row()).toBeUndefined();
    expect(records().map(({ relatedCaseId }) => relatedCaseId)).toEqual([2, 1, null]);
    expect(world.target.ban).toHaveBeenCalledOnce();
    expect(world.banById).not.toHaveBeenCalled();
    // With no expiry left to remove, a ban without a duration is refused again.
    expect(await run('ban', { 'user-id': targetId })).toContain('already banned');
    expect(records()).toHaveLength(3);
  });

  it('does not give a replacement with a similar reason the original ban’s provenance', async () => {
    await run('ban', { user, duration: '1d' });
    const replacement = `${world.target.ban.mock.calls[0]?.[0].reason} (external)`;
    banned(replacement);
    vi.mocked(Date.now).mockReturnValue(now + 10);
    const discordAt = now - 2_000;
    await run(
      'ban',
      { user, duration: '3d' },
      { interactionId: SnowflakeUtil.generate({ timestamp: discordAt }).toString() },
    );
    expect(row()).toMatchObject({
      caseId: 2,
      banReason: replacement,
      provenance: 'adopted',
      auditSince: discordAt,
      confirmedAt: discordAt,
    });
    expect(world.target.ban).toHaveBeenCalledOnce();
  });

  it('honors an external audit change after adoption even when it arrives after an expiry edit', async () => {
    banned('Copied ban reason');
    const discordAt = now - 2_000;
    await run(
      'ban',
      { user, duration: '1d' },
      { interactionId: SnowflakeUtil.generate({ timestamp: discordAt }).toString() },
    );
    vi.mocked(Date.now).mockReturnValue(now + 10);
    await run('ban', { user, duration: '3d' });
    // Same-millisecond events cannot be causally ordered, so count them too.
    audit(AuditLogEvent.MemberBanAdd, discordAt, actorId, 'Copied ban reason');
    expect(row()).toBeUndefined();
    expect(world.target.ban).not.toHaveBeenCalled();
  });

  it('drops a stale expiry when a permanent ban is sent, whatever Discord answers', async () => {
    // An expiry left behind for a user who is no longer banned (lifted while the bot was away).
    setTempBan(container.db, {
      guildId,
      userId: absentId,
      caseId: 99,
      expiresAt: now + day,
      banReason: null,
    });
    world.banById.mockRejectedValueOnce(new Error('socket hang up'));
    expect(await run('ban', { 'user-id': absentId })).toContain('unconfirmed');
    // A permanent ban must never be lifted by the old expiry.
    expect(row(absentId)).toBeUndefined();
    setTempBan(container.db, {
      guildId,
      userId: targetId,
      caseId: 98,
      expiresAt: now + day,
      banReason: null,
    });
    expect(await run('ban', { user })).toContain('Banned');
    expect(row()).toBeUndefined();
  });

  it('refuses message deletion for a user who is already banned', async () => {
    world.members.delete(targetId);
    banned(null);
    expect(await run('ban', { 'user-id': targetId, duration: '1d', 'delete-hours': 24 })).toContain(
      'already banned, so no messages can be deleted',
    );
    expect(records()).toEqual([]);
    expect(row()).toBeUndefined();
  });

  it('does not change the expiry again when the interaction is replayed', async () => {
    world.members.delete(targetId);
    banned(null);
    const replay = { interactionId: SnowflakeUtil.generate({ timestamp: now }).toString() };
    await run('ban', { 'user-id': targetId, duration: '1d' }, replay);
    removeTempBan(container.db, guildId, targetId);
    expect(await run('ban', { 'user-id': targetId, duration: '1d' }, replay)).toContain(
      'already has case #1',
    );
    expect(row()).toBeUndefined();
  });

  it('forgets the expiry when staff lift the ban, and links the unban to its ban', async () => {
    await run('ban', { 'user-id': absentId, duration: '1d' });
    world.unban.mockRejectedValueOnce(apiError(RESTJSONErrorCodes.MissingPermissions, 403));
    expect(await run('unban', { 'user-id': absentId })).toContain('failed');
    expect(row(absentId)).toBeDefined();
    expect(await run('unban', { 'user-id': absentId })).toContain('Unbanned');
    expect(row(absentId)).toBeUndefined();
    expect(records(absentId)[0]).toMatchObject({ action: 'unban', relatedCaseId: 1 });
  });

  describe('with the expiry timer', () => {
    let stop = () => {};
    afterEach(() => stop());

    /** A real timed ban that has just ended, and a timer about to lift it. */
    async function endedBan() {
      await run('ban', { 'user-id': absentId, duration: '1m' });
      const reason = world.banById.mock.calls[0]?.[1].reason ?? null;
      world.fetchBan.mockResolvedValue({ user: makeUser(absentId), reason });
      vi.mocked(Date.now).mockReturnValue(now + 2 * 60_000);
    }
    const startTimer = () => {
      const fake = {
        user: { id: botId },
        guilds: { cache: new Map([[guildId, { ...world.guild, available: true }]]) },
      };
      stop = startTempBanTimer(fake as never);
    };
    const hold = () => {
      let release = () => {};
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      world.unban.mockImplementationOnce(async () => {
        await gate;
        return undefined;
      });
      return release;
    };
    const unbans = () => records(absentId).filter(({ action }) => action === 'unban');

    it('makes staff wait while the timer lifts a ban, and unbans once', async () => {
      await endedBan();
      const release = hold();
      startTimer();
      await vi.waitFor(() => expect(world.unban).toHaveBeenCalledOnce());
      expect(await run('unban', { 'user-id': absentId })).toContain('still running');
      release();
      await vi.waitFor(() => expect(unbans()).toMatchObject([{ status: 'applied' }]));
      expect(unbans()[0]).toMatchObject({ actorId: botId, interactionId: 'expire:1' });
      expect(world.unban).toHaveBeenCalledOnce();
    });

    it('makes the timer wait while staff lift a ban, then leaves it alone', async () => {
      await endedBan();
      const release = hold();
      const staff = run('unban', { 'user-id': absentId });
      await vi.waitFor(() => expect(world.unban).toHaveBeenCalledOnce());
      startTimer();
      await vi.waitFor(() =>
        expect(getTempBan(container.db, guildId, absentId)?.nextAttemptAt).toBeGreaterThan(
          now + 2 * 60_000,
        ),
      );
      release();
      expect(await staff).toContain('Unbanned');
      expect(getTempBan(container.db, guildId, absentId)).toBeUndefined();
      expect(world.unban).toHaveBeenCalledOnce();
      expect(unbans()).toMatchObject([{ actorId, status: 'applied' }]);
    });
  });

  it('shows the expiry in the case, history and settings, and what changed it', async () => {
    await run('ban', { 'user-id': absentId, duration: '1d' });
    world.fetchBan.mockResolvedValue({ user: makeUser(absentId), reason: null });
    await run('ban', { 'user-id': absentId, duration: '2d' });
    const first = await run('case', { id: 1 });
    expect(first).toContain(`**Expires:** ${at(now + day)}`);
    expect(first).toContain('**Ban changed by:** case #2');
    const history = await run('history', { 'user-id': absentId });
    expect(history).toContain(`· until <t:${Math.floor((now + 2 * day) / 1000)}:d> ·`);
    expect(countTempBans(container.db, guildId)).toBe(1);
  });
});

describe('staff durable outcomes', () => {
  it.each([
    [apiError(RESTJSONErrorCodes.MissingPermissions, 403), 'failed', 'failed'],
    [new HTTPError(503, 'Unavailable', 'DELETE', '/test', {}), 'unknown', 'unconfirmed'],
    [new Error('Connection reset'), 'unknown', 'unconfirmed'],
  ] as const)('records %s as %s and does not repeat or notify', async (error, status, label) => {
    world.target.kick.mockRejectedValueOnce(error);
    const options = { user, notify: true };
    const replay = { interactionId: 'original' };
    expect(await run('kick', options, replay)).toContain(`**${label}**`);
    expect(await run('kick', options, replay)).toContain(`already has case #1 (**${label}**)`);
    expect(records()).toMatchObject([{ action: 'kick', status }]);
    expect(world.target.kick).toHaveBeenCalledOnce();
    // Removal notices go out first, while the member can still be reached.
    expect(world.target.send).toHaveBeenCalledOnce();
  });

  it('DMs a kicked member before removing them', async () => {
    expect(await run('kick', { user, notify: true })).toContain(`Kicked ${who}. DM sent.`);
    expect(world.target.send.mock.invocationCallOrder[0]).toBeLessThan(
      world.target.kick.mock.invocationCallOrder[0] ?? 0,
    );
  });

  it('still bans when the DM is blocked', async () => {
    world.target.send.mockRejectedValueOnce(new Error('blocked'));
    expect(await run('ban', { user, notify: true })).toContain("couldn't confirm delivery");
    expect(world.target.ban).toHaveBeenCalledOnce();
  });

  it('puts an unconfirmed outcome in the mod log', async () => {
    const send = vi.fn(async () => undefined);
    client.channels.cache.set(logChannelId, { isSendable: () => true, send } as never);
    setLogChannel(container.db, guildId, 'mod', logChannelId, 1);
    world.target.kick.mockRejectedValueOnce(new Error('Connection reset'));
    await run('kick', { user });
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
    expect(JSON.stringify(send.mock.calls)).toContain('Unconfirmed');
  });

  it('refuses timed-out staff', async () => {
    Object.assign(world.actor, { communicationDisabledUntilTimestamp: Date.now() + day });
    expect(await run('kick', { user })).toContain('timed out');
    expect(world.target.kick).not.toHaveBeenCalled();
  });

  it('returns the original applied case on replay even after a kick removes the member', async () => {
    const replay = { interactionId: 'original' };
    await run('kick', { user }, replay);
    world.members.delete(targetId);
    expect(await run('kick', { user }, replay)).toContain('already has case #1 (**applied**)');
    expect(world.target.kick).toHaveBeenCalledOnce();
    expect(records()).toHaveLength(1);
  });

  it.each([
    [undefined, 'Discord applied it'],
    [apiError(RESTJSONErrorCodes.MissingPermissions, 403), 'Discord refused it'],
    [new Error('Connection reset'), 'Discord did not confirm it'],
  ] as const)(
    'logs the known outcome when local finalization fails: %s',
    async (error, outcome) => {
      const send = vi.fn(async () => undefined);
      client.channels.cache.set(logChannelId, { isSendable: () => true, send } as never);
      setLogChannel(container.db, guildId, 'mod', logChannelId, 1);
      container.db.$client.exec(`
      CREATE TRIGGER fail_case_finalization BEFORE UPDATE ON moderation_cases
      BEGIN SELECT RAISE(ABORT, 'simulated finalization failure'); END;
    `);
      if (error) world.target.kick.mockRejectedValueOnce(error);
      const result = await run('kick', { user, notify: true });
      expect(result).toContain("couldn't save the result of case #1");
      expect(result).toContain('audit log before trying again');
      expect(records()).toMatchObject([{ status: 'pending' }]);
      expect(world.target.kick).toHaveBeenCalledOnce();
      // The stuck pending row leaves a trace in the mod log, built from the in-memory case.
      await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
      const card = JSON.stringify(send.mock.calls);
      expect(card).toContain('Case #1');
      expect(card).toContain(outcome);
      expect(card).toContain('Not saved');
    },
  );

  it('serializes mutations for one member and releases the guard afterwards', async () => {
    const discord = new EventEmitter();
    const discordCalled = once(discord, 'called');
    const discordResult = once(discord, 'accepted');
    world.target.kick.mockImplementationOnce(async () => {
      discord.emit('called');
      await discordResult;
      return undefined;
    });
    const first = run('kick', { user });
    try {
      await Promise.race([discordCalled, first]);
      expect(records()).toMatchObject([{ status: 'pending' }]);
      expect(await run('ban', { user })).toContain('still running');
      expect(world.target.ban).not.toHaveBeenCalled();
    } finally {
      discord.emit('accepted');
      await first;
    }
    expect(await run('ban', { user })).toContain(`Case #2: Banned ${who}.`);
  });
});

describe('staff records', () => {
  it('DMs a warned member by default, with the reason, after recording the case', async () => {
    const reason = 'Spamming <@&1> **here**';
    world.target.send.mockImplementationOnce(async () => {
      expect(getCase(container.db, guildId, 1)?.status).toBe('applied');
      return undefined;
    });
    expect(await run('warn', { user, reason })).toContain('DM sent.');
    expect(world.target.send).toHaveBeenCalledExactlyOnceWith({
      components: expect.any(Array),
      flags: MessageFlags.IsComponentsV2,
      allowedMentions: { parse: [] },
    });
    const content = cardText(world.target.send.mock.calls[0]?.[0]);
    expect(content).toContain('staff warning in **Test Server**');
    expect(content).toContain('**Reason:** Spamming \\<@&1> \\*\\*here\\*\\*');
    expect(content).toContain('Tincazz case #1');
  });

  it('leaves the reason out or skips the DM when staff say so, per action', async () => {
    await run('warn', { user, reason: 'private evidence', 'include-reason': false });
    expect(cardText(world.target.send.mock.calls[0]?.[0])).not.toContain('private evidence');
    await run('warn', { user, reason: 'Spam', notify: false });
    expect(world.target.send).toHaveBeenCalledOnce();
    // A missing reason is not spelled out as a placeholder.
    await run('timeout', { user, duration: '10m' });
    const timeout = cardText(world.target.send.mock.calls[1]?.[0]);
    expect(timeout).toMatch(/You were timed out in \*\*Test Server\*\* until <t:\d+:f>\./);
    expect(timeout).not.toContain('Reason');
  });

  it('shows a case with mentions, IDs and a readable status', async () => {
    await run('warn', { user, reason: 'Spam', notify: false });
    const shown = await run('case', { id: 1 });
    expect(shown).toContain(`**Target:** ${who}`);
    expect(shown).toContain(`**Moderator:** ${userText(actorId)}`);
    expect(shown).toContain('**Status:** applied');
    reserveCase(container.db, {
      guildId,
      interactionId: 'lost',
      targetId: '100000000000000010',
      actorId,
      action: 'lock',
      reason: 'Raid',
      createdAt: 1,
    });
    container.db.$client.exec(`UPDATE moderation_cases SET status = 'unknown' WHERE id = 2`);
    const channel = await run('case', { id: 2 });
    expect(channel).toContain('**Target:** <#100000000000000010> (`100000000000000010`)');
    expect(channel).toContain('**Status:** unconfirmed');
  });

  it('never DMs a note', async () => {
    await run('note', { user, text: 'watch this one' });
    expect(world.target.send).not.toHaveBeenCalled();
  });

  it('follows the server defaults, which a per-action option overrides', async () => {
    setModerationDmDefaults(container.db, guildId, { notify: false }, 1);
    await run('warn', { user, reason: 'Spam' });
    expect(world.target.send).not.toHaveBeenCalled();
    setModerationDmDefaults(container.db, guildId, { notify: true, includeReason: false }, 2);
    await run('warn', { user, reason: 'Spam' });
    expect(cardText(world.target.send.mock.calls[0]?.[0])).not.toContain('Spam');
    await run('warn', { user, reason: 'Flood', 'include-reason': true });
    expect(cardText(world.target.send.mock.calls[1]?.[0])).toContain('Flood');
    setModerationDmDefaults(container.db, guildId, { notify: false }, 3);
    await run('warn', { user, reason: 'Spam', notify: true });
    expect(world.target.send).toHaveBeenCalledTimes(3);
  });

  it('says include-reason had no effect when no DM is sent', async () => {
    const unused =
      'No DM was sent (DMs are off for this action), so `include-reason` had no effect.';
    expect(await run('warn', { user, reason: 'Spam', notify: false, 'include-reason': true })).toBe(
      `Case #1: Warned ${who}. ${unused}`,
    );
    setModerationDmDefaults(container.db, guildId, { notify: false }, 1);
    expect(await run('kick', { user, 'include-reason': false })).toBe(
      `Case #2: Kicked ${who}. ${unused}`,
    );
    setModerationDmDefaults(container.db, guildId, { notify: true }, 2);
    expect(await run('warn', { 'user-id': absentId, reason: 'Spam', 'include-reason': true })).toBe(
      `Case #3: Warned ${userText(absentId)}. No DM was sent: the target was not a current human member.`,
    );
    // Without include-reason, a DM that is off by default is not worth a word.
    setModerationDmDefaults(container.db, guildId, { notify: false }, 3);
    expect(await run('warn', { user, reason: 'Spam' })).toBe(`Case #4: Warned ${who}.`);
  });

  it('only mentions a missing DM when staff asked for one', async () => {
    expect(await run('ban', { 'user-id': absentId })).not.toContain('DM');
    expect(await run('unban', { 'user-id': absentId })).not.toContain('DM');
    expect(await run('ban', { 'user-id': absentId, notify: true })).toContain('No DM was sent');
  });

  it('keeps note text out of a routed log and private cases inaccessible to non-staff', async () => {
    const send = vi.fn(async () => undefined);
    client.channels.cache.set(logChannelId, { isSendable: () => true, send } as never);
    setLogChannel(container.db, guildId, 'mod', logChannelId, 1);
    const text = 'confidential staff note';
    const reason = 'confidential warning reason';
    await run('note', { user, text });
    await run('warn', { user, reason, notify: false });
    expect(send).toHaveBeenCalledTimes(2);
    const notices = JSON.stringify(send.mock.calls);
    expect(notices).not.toContain(text);
    // The mod log is for staff: a case card carries the reason, never a note's text.
    expect(notices).toContain(reason);
    expect(await run('case', { id: 1 })).toContain(text);
    expect(await run('case', { id: 2 })).toContain(reason);
    world.actor.permissions = new PermissionsBitField(0n);
    expect(await run('case', { id: 1 })).toContain('You need');
    expect(await run('history', { user })).toContain('You need');
    expect(world.target.send).not.toHaveBeenCalled();
  });

  it('does not pass private case text to Sapphire when Discord rejects the reply', async () => {
    const text = 'private case evidence';
    await run('note', { user, text });
    const interaction = makeInteraction('case', { id: 1 });
    interaction.editReply.mockImplementationOnce(async (body) => {
      throw new DiscordAPIError(
        { code: RESTJSONErrorCodes.UnknownWebhook, message: 'Unknown Webhook' },
        RESTJSONErrorCodes.UnknownWebhook,
        404,
        'PATCH',
        '/test',
        { body },
      );
    });

    const result = moderationCommand(client, 'case').chatInputRun(interaction as never);
    await expect(result).rejects.toThrow(
      `Could not send private moderation reply for interaction ${interaction.id}`,
    );
    const error = await result.catch((error: unknown) => error);
    expect(error).not.toHaveProperty('requestBody');
    expect(error).not.toHaveProperty('cause');
    const payload = interaction.editReply.mock.calls[0]?.[0];
    expect(payload).toMatchObject({ allowedMentions: { parse: [] } });
    expect(cardText(payload)).toContain(text);
  });

  it('keeps a revoked warning in history but hides it from active warnings', async () => {
    await run('warn', { user, reason: 'Original warning' });
    await run('warn', { user, reason: 'Second warning' });
    world.actor.permissions = new PermissionsBitField(0n);
    expect(await run('revoke-warning', { case: 1 })).toContain('You need');
    world.actor.permissions = new PermissionsBitField(ManageMessages);
    world.members.set(targetId, member(targetId, 8));
    expect(await run('revoke-warning', { case: 1 })).toContain('at or above yours');
    world.members.delete(targetId);
    expect(await run('revoke-warning', { case: 1 })).toContain(
      `Case #3: Revoked the warning for ${who}.`,
    );
    expect(await run('revoke-warning', { case: 1 })).toContain('already been revoked');
    expect(await run('case', { id: 1 })).toContain('**Revoked by:** case #3');
    expect(await run('case', { id: 3 })).toContain('**Related case:** #1');
    const all = await run('history', { 'user-id': targetId });
    expect(all).toContain('#1 · warn');
    expect(all).toContain('#3 · revoke warning');
    const active = await run('history', { 'user-id': targetId, 'active-warnings': true });
    expect(active).toContain('#2 · warn');
    expect(active).not.toMatch(/#[13] ·/u);
  });

  it('pages departed-user history with Older and Newer buttons, in one server only', async () => {
    for (let i = 1; i <= 12; i++) {
      reserveCase(container.db, {
        guildId,
        interactionId: `seed${i}`,
        targetId,
        actorId,
        action: 'warn',
        reason: 'Seed warning',
        createdAt: 1,
        status: 'applied',
      });
    }
    reserveCase(container.db, {
      guildId: otherGuildId,
      interactionId: 'other',
      targetId,
      actorId,
      action: 'note',
      reason: 'Other guild',
      createdAt: 1,
      status: 'applied',
    });
    world.members.delete(targetId);
    const first = await run('history', { 'user-id': targetId, 'active-warnings': true });
    expect(first.match(/#\d+ ·/gu)).toHaveLength(historyPageSize);
    expect(first).toContain('#12 · warn · applied · <@100000000000000002>');
    expect(first).toContain('Seed warning');
    expect(first).not.toContain('before:');
    // Only Older is live on the first page.
    expect(buttons()).toEqual([`mh:o:${targetId}:3:a`]);
    const older = await pressHistory(`mh:o:${targetId}:3:a`);
    expect(older.match(/#\d+ ·/gu)).toEqual(['#2 ·', '#1 ·']);
    expect(buttons()).toEqual([`mh:n:${targetId}:2:a`]);
    const newer = await pressHistory(`mh:n:${targetId}:2:a`);
    expect(newer.match(/#\d+ ·/gu)?.[0]).toBe('#12 ·');
    expect(newer.match(/#\d+ ·/gu)).toHaveLength(historyPageSize);
    const unfiltered = await pressHistory(`mh:o:${targetId}:3:c`);
    expect(unfiltered).not.toContain('note');
    expect(await run('case', { id: 1 })).not.toContain('Other guild');
  });

  it('opens the same private history from the Mod history user menu, for staff only', async () => {
    await run('warn', { user, reason: 'Spam', notify: false });
    const menu = (caller = actorId) => {
      const editReply = vi.fn(async (_body: { content: string }) => undefined);
      const interaction = {
        id: String(++nextInteraction),
        guild: world.guild,
        guildId,
        user: makeUser(caller),
        targetUser: user,
        isUserContextMenuCommand: () => true,
        deferReply: vi.fn(async (_options: unknown) => undefined),
        editReply,
      };
      return interaction;
    };
    const staff = menu();
    await openHistoryMenu(client, staff);
    expect(staff.deferReply).toHaveBeenCalledExactlyOnceWith({ flags: MessageFlags.Ephemeral });
    expect(cardText(staff.editReply.mock.calls[0]?.[0])).toContain(`Moderation history for ${who}`);
    expect(cardText(staff.editReply.mock.calls[0]?.[0])).toContain('#1 · warn');
    world.actor.permissions = new PermissionsBitField(0n);
    const member = menu();
    await openHistoryMenu(client, member);
    expect(cardText(member.editReply.mock.calls[0]?.[0])).toContain('You need');
  });

  it('checks staff permissions again on every page press', async () => {
    await run('warn', { user, reason: 'Spam', notify: false });
    world.actor.permissions = new PermissionsBitField(0n);
    expect(await pressHistory(`mh:o:${targetId}:2:c`)).toContain('You need');
    expect(buttons()).toEqual([]);
  });

  it('shows who acted and a clipped reason, never note text, within one message', async () => {
    const markdown = '*_`~|>#[]()'.repeat(60).slice(0, memberLimits.textLength);
    for (let i = 1; i <= historyPageSize + 2; i++) {
      reserveCase(container.db, {
        guildId,
        interactionId: `long${i}`,
        targetId,
        actorId: '10000000000000000099',
        action: 'revoke-warning',
        reason: markdown,
        createdAt: 1,
        // The longest expiry a line can show.
        expiresAt: 9_999_999_999_000,
        status: 'applied',
      });
    }
    await run('note', { user, text: 'secret note text' });
    const page = await run('history', { user });
    expect(page.length).toBeLessThanOrEqual(2000);
    expect(page).toContain('<@10000000000000000099>');
    expect(page).toContain('*(note text in the case)*');
    expect(page).not.toContain('secret note text');
    expect(page).toContain('…');
  });
});
