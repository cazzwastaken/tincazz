import { container } from '@sapphire/framework';
import {
  ApplicationIntegrationType,
  InteractionContextType,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import { closeDatabase, openDatabase } from '../src/db/index.js';
import {
  antinukeCommand,
  antinukeLimits,
  antinukeOwnerOnly,
  antinukeSettings,
  beginQuarantine,
  isQuarantined,
  isTrusted,
  quarantineRoles,
  setAntinukeSettings,
  setQuarantineRoleStatus,
  trust,
} from '../src/features/antinuke/index.js';
import { logConfig, logMod } from '../src/features/logs/send.js';
import { settingsOverviewText } from '../src/features/settings/cards.js';
import { buildSettingsView } from '../src/features/settings/view.js';
import {
  apiError,
  makeNukeWorld,
  type NukeWorld,
  nukeIds,
  nukeRole,
  stubNukeClient,
} from './support/antinuke.js';
import { testEnv } from './support/env.js';

vi.mock('../src/features/logs/send.js', () => ({
  logMod: vi.fn(async () => undefined),
  logConfig: vi.fn(async () => undefined),
  logEconomy: vi.fn(async () => undefined),
  sendLog: vi.fn(async () => true),
}));

const { guildId, ownerId, botId, actorId, otherId } = nukeIds;

let world: NukeWorld;

beforeEach(() => {
  container.db = openDatabase(':memory:');
  container.logger = { warn: vi.fn(), error: vi.fn(), info: vi.fn() } as never;
  stubNukeClient();
  world = makeNukeWorld();
  world.bot.permissions.add(PermissionFlagsBits.ViewAuditLog);
  vi.mocked(logConfig).mockClear();
  vi.mocked(logMod).mockClear();
});

afterEach(() => closeDatabase(container.db));

async function run(sub: string, options: Record<string, unknown> = {}, userId: string = ownerId) {
  const editReply = vi.fn(async (_body: unknown) => undefined);
  const interaction = {
    guild: world.guild,
    guildId,
    user: { id: userId },
    client: { user: { id: botId } },
    options: {
      getSubcommand: () => sub,
      getInteger: (name: string) => (options[name] as number | undefined) ?? null,
      getString: (name: string) => (options[name] as string | undefined) ?? null,
      getUser: (name: string) => options[name] ?? null,
    },
    deferReply: vi.fn(async (_options: unknown) => undefined),
    editReply,
  };
  await antinukeCommand(interaction as never);
  expect(interaction.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
  return JSON.stringify(editReply.mock.calls[0]?.[0]);
}

const user = (id: string) => ({ id });
const configEvents = () => vi.mocked(logConfig).mock.calls.map(([, event]) => event);

describe('/antinuke registration', () => {
  it('is a server command hidden behind Administrator', async () => {
    const client = createClient(testEnv);
    await client.stores.load();
    const piece = client.stores.get('commands').get('antinuke');
    expect(piece).toBeDefined();
    const builders: { toJSON(): Record<string, unknown> }[] = [];
    piece?.registerApplicationCommands?.({
      registerChatInputCommand: (build: (b: unknown) => unknown) => {
        builders.push(build(new SlashCommandBuilder()) as never);
      },
    } as never);
    const json = builders[0]?.toJSON() ?? {};
    expect(json.default_member_permissions).toBe(String(PermissionFlagsBits.Administrator));
    expect(json.integration_types).toEqual([ApplicationIntegrationType.GuildInstall]);
    expect(json.contexts).toEqual([InteractionContextType.Guild]);
    await client.destroy();
  });
});

describe('/antinuke is for the owner only', () => {
  it.each(['enable', 'disable', 'trust', 'untrust', 'status', 'restore'])(
    'refuses %s from anyone else, changing nothing',
    async (sub) => {
      trust(container.db, guildId, otherId, 1);
      beginQuarantine(container.db, { guildId, userId: otherId, roleIds: [], now: 1 });
      const reply = await run(sub, { user: user(otherId) }, actorId);
      expect(reply).toContain('Only the server owner');
      expect(antinukeSettings(container.db, guildId).enabled).toBe(false);
      expect(isTrusted(container.db, guildId, otherId)).toBe(true);
      expect(isQuarantined(container.db, guildId, otherId)).toBe(true);
      expect(configEvents()).toEqual([]);
    },
  );

  it('checks the current owner, after a transfer', async () => {
    world.guild.fetch.mockImplementation(async () => ({ ...world.guild, ownerId: actorId }));
    expect(await run('status')).toContain(antinukeOwnerOnly.slice(0, 20));
    expect(await run('status', {}, actorId)).toContain('Anti-nuke');
  });
});

describe('/antinuke enable and disable', () => {
  it('turns on with the defaults, then changes them, logging each change', async () => {
    const enabled = await run('enable');
    expect(enabled).toContain('quarantine at 5 actions in 60 seconds');
    expect(enabled).toContain('can quarantine a non-owner admin responding to a raid');
    expect(antinukeSettings(container.db, guildId)).toEqual({
      enabled: true,
      threshold: antinukeLimits.defaultThreshold,
      windowSeconds: antinukeLimits.defaultWindowSeconds,
      mode: 'quarantine',
    });
    expect(await run('enable')).toContain('already on');
    await run('enable', { threshold: 3, seconds: 20, mode: 'alert' });
    expect(antinukeSettings(container.db, guildId)).toMatchObject({
      threshold: 3,
      windowSeconds: 20,
      mode: 'alert',
    });
    expect(configEvents()).toEqual([
      expect.objectContaining({ type: 'antinuke_enabled', actorId: ownerId }),
      expect.objectContaining({
        type: 'antinuke_enabled',
        previous: expect.objectContaining({ threshold: 5 }),
      }),
    ]);
    expect(await run('disable')).toContain('Anti-nuke is off');
    expect(antinukeSettings(container.db, guildId)).toMatchObject({ enabled: false, threshold: 3 });
    expect(await run('disable')).toContain('already off');
    expect(configEvents().at(-1)).toEqual({ type: 'antinuke_disabled', actorId: ownerId });
  });

  it('warns when it cannot work', async () => {
    world.bot.permissions.remove(PermissionFlagsBits.ViewAuditLog);
    expect(await run('enable')).toContain('View Audit Log');
  });
});

describe('/antinuke trust and untrust', () => {
  it('trusts users and bots, up to the limit, and logs each change', async () => {
    const trusted = await run('trust', { user: user(otherId) });
    expect(trusted).toContain('still counts their actions and alerts');
    expect(trusted).toContain("won't quarantine them");
    expect(isTrusted(container.db, guildId, otherId)).toBe(true);
    expect(await run('trust', { user: user(otherId) })).toContain('already trusted');
    expect(await run('trust', { user: user(ownerId) })).toContain('never counted');
    expect(await run('trust', { user: user(botId) })).toContain('never counted');
    for (let i = 1; i < antinukeLimits.maxTrusted; i++) trust(container.db, guildId, `t${i}`, i);
    expect(await run('trust', { user: user(actorId) })).toContain('up to 25');
    expect(await run('untrust', { user: user(otherId) })).toContain('can be quarantined');
    expect(await run('untrust', { user: user(otherId) })).toContain("isn't trusted");
    expect(configEvents()).toEqual([
      { type: 'antinuke_trusted', actorId: ownerId, userId: otherId },
      { type: 'antinuke_untrusted', actorId: ownerId, userId: otherId },
    ]);
  });
});

describe('/antinuke status', () => {
  it('says when it is off', async () => {
    expect(await run('status')).toContain('**Off.**');
  });

  it('says protection is effective, or why not', async () => {
    setAntinukeSettings(
      container.db,
      guildId,
      { enabled: true, threshold: 5, windowSeconds: 60, mode: 'quarantine' },
      1,
    );
    // The world has a staff role above the bot.
    const gaps = await run('status');
    expect(gaps).toContain('Protection works, with gaps');
    expect(gaps).toContain(`<@&${world.roles.high.id}>`);
    expect(gaps).toContain(`<@&${world.roles.managed.id}>`);

    world.guild.roles.cache.delete(world.roles.high.id);
    expect(await run('status')).toContain('Protection is effective');

    world.bot.permissions.remove(PermissionFlagsBits.ViewAuditLog);
    world.everyone.permissions.add(PermissionFlagsBits.BanMembers);
    const broken = await run('status');
    expect(broken).toContain('not effective');
    expect(broken).toContain('View Audit Log');
    expect(broken).toContain('Ban Members');
  });
});

describe('/settings show', () => {
  it('raises what stops anti-nuke working, and counts trusted IDs and quarantines', () => {
    setAntinukeSettings(
      container.db,
      guildId,
      { enabled: true, threshold: 5, windowSeconds: 60, mode: 'quarantine' },
      1,
    );
    trust(container.db, guildId, otherId, 1);
    world.bot.permissions.remove(PermissionFlagsBits.ViewAuditLog);
    const view = buildSettingsView(container.db, world.guild as never, guildId);
    expect(view.antinuke.trusted).toBe(1);
    expect(view.antinuke.problems.join(' ')).toContain('View Audit Log');
    expect(view.antinuke.problems.join(' ')).toContain('at or above mine');
    const overview = settingsOverviewText(view);
    expect(overview).toContain('Anti-nuke: I need **View Audit Log**');
  });
});

describe('/antinuke restore', () => {
  function quarantined() {
    const { staff, mods, plain } = world.roles;
    const gone = nukeRole('300000000000000077', 2);
    const rows = [staff.id, mods.id, plain.id, gone.id];
    beginQuarantine(container.db, { guildId, userId: actorId, roleIds: rows, now: 1 });
    const set = (roleId: string, status: 'removed' | 'refused' | 'unknown') =>
      setQuarantineRoleStatus(container.db, { guildId, userId: actorId, roleId }, status);
    set(staff.id, 'removed');
    set(mods.id, 'unknown');
    set(plain.id, 'refused');
    set(gone.id, 'removed');
    world.actor.roles.cache.delete(staff.id);
    world.actor.roles.cache.delete(mods.id);
    world.actor.roles.cache.delete(plain.id);
  }

  it('gives back only what was removed, still exists and can be assigned, then ends it', async () => {
    quarantined();
    const reply = await run('restore', { user: user(actorId) });
    const added = world.addRole.mock.calls.map(([options]) => options.role).sort();
    expect(added).toEqual([world.roles.staff.id, world.roles.mods.id].sort());
    for (const [options] of world.addRole.mock.calls) {
      expect(options.reason.startsWith('Tincazz anti-nuke')).toBe(true);
    }
    expect(reply).toContain('no longer quarantined');
    expect(reply).toContain('deleted');
    expect(isQuarantined(container.db, guildId, actorId)).toBe(false);
    expect(quarantineRoles(container.db, guildId, actorId)).toEqual([]);
    expect(vi.mocked(logMod).mock.calls[0]?.[1]).toMatchObject({
      type: 'antinuke_restored',
      actorId: ownerId,
      userId: actorId,
      inServer: true,
    });
  });

  it('skips a role moved above the bot and one Discord refuses, and never sends twice', async () => {
    quarantined();
    world.roles.staff.position = 11;
    world.addRole.mockRejectedValueOnce(apiError(10011, 404));
    const reply = await run('restore', { user: user(actorId) });
    expect(world.addRole).toHaveBeenCalledOnce();
    expect(reply).toContain('at or above my highest role');
    expect(reply).toContain('Discord refused it');
    expect(isQuarantined(container.db, guildId, actorId)).toBe(false);
  });

  it('changes nothing when their roles cannot be read, or they are not quarantined', async () => {
    expect(await run('restore', { user: user(actorId) })).toContain("isn't quarantined");
    quarantined();
    world.fetch.mockImplementation(async ({ user: id }) => {
      if (id === actorId) throw new Error('network');
      return world.members.get(id) as never;
    });
    expect(await run('restore', { user: user(actorId) })).toContain("couldn't read");
    expect(isQuarantined(container.db, guildId, actorId)).toBe(true);
    expect(world.addRole).not.toHaveBeenCalled();
  });

  it('ends the quarantine of someone who left, with nothing to give back', async () => {
    quarantined();
    world.members.delete(actorId);
    expect(await run('restore', { user: user(actorId) })).toContain("aren't in the server");
    expect(isQuarantined(container.db, guildId, actorId)).toBe(false);
  });
});
