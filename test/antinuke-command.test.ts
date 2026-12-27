import { container } from '@sapphire/framework';
import {
  ApplicationIntegrationType,
  InteractionContextType,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import * as fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import { closeDatabase } from '../src/db/index.js';
import {
  antinukeAccessDenied,
  antinukeCommand,
  antinukeLimits,
  antinukePrefixCommand,
  antinukePrefixHint,
  antinukeSettings,
  beginQuarantine,
  isQuarantined,
  isTrusted,
  markQuarantineRoleAttempt,
  onAntinukeAuditEntry,
  quarantineRoles,
  respondToNuke,
  setAntinukeSettings,
  setQuarantineRoleStatus,
  trust,
} from '../src/features/antinuke/index.js';
import { logConfig, logMod } from '../src/features/logs/send.js';
import { settingsOverviewText } from '../src/features/settings/cards.js';
import { buildSettingsView } from '../src/features/settings/view.js';
import {
  apiError,
  auditEntry,
  makeNukeWorld,
  type NukeWorld,
  nukeIds,
  nukeRole,
  signal,
  stubNukeClient,
} from './support/antinuke.js';
import { testDatabase } from './support/db.js';
import { testEnv } from './support/env.js';

vi.mock('../src/features/logs/send.js', () => ({
  logMod: vi.fn(async () => undefined),
  logConfig: vi.fn(async () => undefined),
  logEconomy: vi.fn(async () => undefined),
  sendLog: vi.fn(async () => true),
}));

const { guildId, ownerId, botId, actorId, otherId } = nukeIds;
const thresholdBurst = { counts: { ban: 5 }, total: 5, firstAt: 0, lastAt: 0 };

let world: NukeWorld;

beforeEach(() => {
  container.db = testDatabase();
  container.logger = { warn: vi.fn(), error: vi.fn(), info: vi.fn() } as never;
  stubNukeClient();
  world = makeNukeWorld();
  container.antinukeTracker = undefined;
  world.bot.permissions.add(PermissionFlagsBits.ViewAuditLog);
  vi.mocked(logConfig).mockClear();
  vi.mocked(logMod).mockClear();
});

afterEach(() => {
  closeDatabase(container.db);
  container.antinukeProtection = undefined;
});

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

describe('/antinuke access', () => {
  it.each(['enable', 'disable', 'trust', 'untrust', 'status', 'restore'])(
    'refuses %s from a member without the highest role, changing nothing',
    async (sub) => {
      trust(container.db, guildId, otherId, 1);
      beginQuarantine(container.db, { guildId, userId: otherId, roleIds: [], now: 1 });
      const reply = await run(sub, { user: user(otherId) }, otherId);
      expect(reply).toContain('Only the server owner or an administrator');
      expect(antinukeSettings(container.db, guildId).enabled).toBe(false);
      expect(isTrusted(container.db, guildId, otherId)).toBe(true);
      expect(isQuarantined(container.db, guildId, otherId)).toBe(true);
      expect(configEvents()).toEqual([]);
    },
  );

  it.each([
    ['enable', actorId],
    ['disable', actorId],
    ['trust', actorId],
    ['untrust', actorId],
    ['restore', otherId],
  ])(
    'refuses %s on %s from a highest-role administrator anti-nuke quarantined',
    async (sub, targetId) => {
      beginQuarantine(container.db, { guildId, userId: actorId, roleIds: [], now: 1 });
      beginQuarantine(container.db, { guildId, userId: otherId, roleIds: [], now: 1 });
      const reply = await run(sub, { user: user(targetId) }, actorId);
      expect(reply).toContain('Anti-nuke quarantined you');
      expect(antinukeSettings(container.db, guildId).enabled).toBe(false);
      expect(isTrusted(container.db, guildId, actorId)).toBe(false);
      expect(isQuarantined(container.db, guildId, actorId)).toBe(true);
      expect(isQuarantined(container.db, guildId, otherId)).toBe(true);
      expect(configEvents()).toEqual([]);
    },
  );

  it('still shows status to a quarantined administrator, and lets the owner restore them', async () => {
    beginQuarantine(container.db, { guildId, userId: actorId, roleIds: [], now: 1 });
    expect(await run('status', {}, actorId)).not.toContain('Anti-nuke quarantined you');
    await run('restore', { user: user(actorId) }, ownerId);
    expect(isQuarantined(container.db, guildId, actorId)).toBe(false);
  });

  it('lets an administrator holding the highest role enable it', async () => {
    const reply = await run('enable', {}, actorId);
    expect(reply).toContain('Anti-nuke is on');
    expect(antinukeSettings(container.db, guildId).enabled).toBe(true);
    expect(configEvents()).toEqual([
      expect.objectContaining({ type: 'antinuke_enabled', actorId }),
    ]);
  });

  it('refuses an administrator whose highest role is lower', async () => {
    const lowerAdmin = nukeRole('300000000000000010', 6, PermissionFlagsBits.Administrator);
    world.guild.roles.cache.set(lowerAdmin.id, lowerAdmin);
    world.other.roles.cache.set(lowerAdmin.id, lowerAdmin);
    world.other.permissions.add(PermissionFlagsBits.Administrator);
    expect(await run('enable', {}, otherId)).toContain(antinukeAccessDenied);
    expect(antinukeSettings(container.db, guildId).enabled).toBe(false);
  });

  it('refuses a highest-role holder without Administrator', async () => {
    const top = nukeRole('300000000000000010', 13);
    world.guild.roles.cache.set(top.id, top);
    world.other.roles.cache.set(top.id, top);
    expect(await run('enable', {}, otherId)).toContain(antinukeAccessDenied);
    expect(antinukeSettings(container.db, guildId).enabled).toBe(false);
  });

  it('refuses Administrator granted only by @everyone', async () => {
    world.guild.roles.cache.clear();
    world.guild.roles.cache.set(guildId, world.everyone);
    world.everyone.permissions.add(PermissionFlagsBits.Administrator);
    world.other.permissions.add(PermissionFlagsBits.Administrator);
    expect(await run('enable', {}, otherId)).toContain(antinukeAccessDenied);
    expect(antinukeSettings(container.db, guildId).enabled).toBe(false);
  });

  it('checks the current owner, after a transfer', async () => {
    world.guild.fetch.mockImplementation(async () => ({ ...world.guild, ownerId: actorId }));
    expect(await run('status')).toContain(antinukeAccessDenied.slice(0, 20));
    expect(await run('status', {}, actorId)).toContain('Anti-nuke');
  });

  it('refuses the former owner when ownership changes during the bot lookup', async () => {
    world.fetch.mockImplementationOnce(async () => {
      world.guild.ownerId = otherId;
      return world.bot;
    });
    expect(await run('enable')).toContain(antinukeAccessDenied);
    expect(antinukeSettings(container.db, guildId).enabled).toBe(false);
    expect(configEvents()).toEqual([]);
  });

  it('refuses an administrator whose highest role is removed during the bot lookup', async () => {
    world.fetch.mockImplementationOnce(async () => {
      world.actor.roles.cache.delete(world.roles.high.id);
      return world.bot;
    });
    expect(await run('enable', {}, actorId)).toContain(antinukeAccessDenied);
    expect(antinukeSettings(container.db, guildId).enabled).toBe(false);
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

  it('refuses the freshly read owner and can trust the previous owner', async () => {
    world.guild.fetch.mockImplementation(async () => ({ ...world.guild, ownerId: actorId }));
    expect(await run('trust', { user: user(actorId) }, actorId)).toContain('never counted');
    expect(await run('trust', { user: user(ownerId) }, actorId)).toContain('Trusted');
    expect(isTrusted(container.db, guildId, actorId)).toBe(false);
    expect(isTrusted(container.db, guildId, ownerId)).toBe(true);
  });

  it('can quarantine a new burst immediately after untrust, without counting repeated audit entries', async () => {
    await run('enable');
    await run('trust', { user: user(actorId) });
    const at = Date.now();
    const first = Array.from({ length: 5 }, (_, i) => auditEntry(actorId, at + i));
    const feed = (entry: (typeof first)[number]) =>
      onAntinukeAuditEntry(entry, world.guild as never);
    expect(first.map(feed)).toEqual([false, false, false, false, true]);
    await vi.waitFor(() => expect(world.owner.send).toHaveBeenCalledOnce());
    expect(world.removeRole).not.toHaveBeenCalled();
    await run('untrust', { user: user(actorId) });
    expect(first.map(feed)).toEqual([false, false, false, false, false]);
    const next = Array.from({ length: 5 }, (_, i) => auditEntry(actorId, at + 10 + i));
    expect(next.map(feed)).toEqual([false, false, false, false, true]);
    await vi.waitFor(() => expect(world.removeRole).toHaveBeenCalled());
    await vi.waitFor(() => expect(world.owner.send).toHaveBeenCalledTimes(2));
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

  it("reports a shared moderator role at the bot's own level but not its bot-only role", async () => {
    await run('enable');
    const shared = world.roles.high;
    world.bot.roles.cache.set(shared.id, shared);
    const reply = await run('status');
    expect(reply).toContain('Moderator roles at or above mine');
    expect(reply).toContain(`<@&${shared.id}>`);
    expect(reply).not.toContain(`<@&${world.botRole.id}>`);
  });

  it('reports unfinished removals while disabled, with a bounded list', async () => {
    for (let i = 0; i < 40; i++) {
      const userId = String(400_000_000_000_000_000n + BigInt(i));
      beginQuarantine(container.db, { guildId, userId, roleIds: [world.roles.staff.id], now: i });
    }
    const reply = await run('status');
    expect(reply).toContain('**Off.**');
    expect(reply).toContain(
      'Unfinished role removals from an interrupted quarantine or failed save',
    );
    expect(reply).toContain('<@400000000000000000>');
    expect(reply).toContain('and 25 more');
    expect(reply).not.toContain('<@400000000000000039>');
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
  it('lets a quarantined highest-role administrator end their own, after a real quarantine', async () => {
    await run('enable');
    await respondToNuke(
      world.guild as never,
      actorId,
      thresholdBurst,
      antinukeSettings(container.db, guildId),
    );
    const { staff, mods } = world.roles;
    expect(world.actor.roles.cache.has(staff.id)).toBe(false);
    vi.mocked(logMod).mockClear();

    expect(await run('restore', { user: user(actorId) }, actorId)).toContain(
      'no longer quarantined',
    );
    expect(isQuarantined(container.db, guildId, actorId)).toBe(false);
    expect(world.actor.roles.cache.has(staff.id)).toBe(true);
    expect(world.actor.roles.cache.has(mods.id)).toBe(true);
    expect(vi.mocked(logMod).mock.calls[0]?.[1]).toMatchObject({
      type: 'antinuke_restored',
      actorId,
      userId: actorId,
    });
    expect(await run('trust', { user: user(actorId) }, actorId)).toContain('Trusted');
  });

  describe('when the quarantine took the role that gave them Administrator', () => {
    beforeEach(() => {
      const { staff, high } = world.roles;
      high.permissions.remove(PermissionFlagsBits.Administrator);
      staff.permissions.add(PermissionFlagsBits.Administrator);
      world.actor.permissions.remove(PermissionFlagsBits.Administrator);
      quarantined();
    });

    it('lets them restore themselves, and nothing else', async () => {
      beginQuarantine(container.db, { guildId, userId: otherId, roleIds: [], now: 1 });
      for (const sub of ['enable', 'disable', 'trust', 'untrust', 'status', 'restore']) {
        expect(await run(sub, { user: user(otherId) }, actorId)).toContain(antinukeAccessDenied);
      }
      expect(isQuarantined(container.db, guildId, otherId)).toBe(true);
      expect(await run('restore', { user: user(actorId) }, actorId)).toContain(
        'no longer quarantined',
      );
      expect(isQuarantined(container.db, guildId, actorId)).toBe(false);
    });

    it('keeps the quarantine when Administrator cannot be given back, so they can try again', async () => {
      world.addRole.mockRejectedValueOnce(apiError(50013, 403));
      expect(await run('restore', { user: user(actorId) }, actorId)).toContain(
        'You are still quarantined',
      );
      expect(isQuarantined(container.db, guildId, actorId)).toBe(true);
      expect(vi.mocked(logMod).mock.calls[0]?.[1]).toMatchObject({ kept: 'retry' });
      expect(await run('restore', { user: user(actorId) }, actorId)).toContain(
        'no longer quarantined',
      );
      expect(world.actor.roles.cache.has(world.roles.staff.id)).toBe(true);
    });

    it('stops giving roles back once they lose the highest role', async () => {
      world.beforeRoleDispatch.mockImplementationOnce(async () => {
        world.actor.roles.cache.delete(world.roles.high.id);
      });
      expect(await run('restore', { user: user(actorId) }, actorId)).toContain(
        'You are no longer the highest administrator',
      );
      expect(world.addRole).not.toHaveBeenCalled();
      expect(isQuarantined(container.db, guildId, actorId)).toBe(true);
      expect(logMod).not.toHaveBeenCalled();
    });

    it('refuses them once they no longer hold the highest role', async () => {
      world.actor.roles.cache.delete(world.roles.high.id);
      expect(await run('restore', { user: user(actorId) }, actorId)).toContain(
        antinukeAccessDenied,
      );
      expect(isQuarantined(container.db, guildId, actorId)).toBe(true);
      expect(world.addRole).not.toHaveBeenCalled();
    });

    it('refuses them once that role no longer grants Administrator', async () => {
      world.roles.staff.permissions.remove(PermissionFlagsBits.Administrator);
      expect(await run('restore', { user: user(actorId) }, actorId)).toContain(
        antinukeAccessDenied,
      );
      expect(isQuarantined(container.db, guildId, actorId)).toBe(true);
    });
  });

  describe('when the bot sits above every staff role', () => {
    const prefix = async (words: string[], userId: string = actorId) => {
      const reply = vi.fn(async (_body: unknown) => undefined);
      const message = { guild: world.guild, author: { id: userId }, reply };
      await antinukePrefixCommand(message as never, words);
      return JSON.stringify(reply.mock.calls);
    };

    beforeEach(async () => {
      const { staff, high, managed } = world.roles;
      world.guild.roles.cache.delete(high.id);
      world.actor.roles.cache.delete(high.id);
      world.actor.roles.cache.delete(managed.id);
      staff.permissions.add(PermissionFlagsBits.Administrator);
      await run('enable');
      await respondToNuke(
        world.guild as never,
        actorId,
        thresholdBurst,
        antinukeSettings(container.db, guildId),
      );
      world.actor.permissions.remove(PermissionFlagsBits.Administrator);
      expect(world.actor.roles.cache.has(staff.id)).toBe(false);
      vi.mocked(logMod).mockClear();
    });

    it('lets the highest administrator restore themselves and DMs the owner', async () => {
      expect(await prefix(['restore'])).toContain('no longer quarantined');
      expect(isQuarantined(container.db, guildId, actorId)).toBe(false);
      expect(world.actor.roles.cache.has(world.roles.staff.id)).toBe(true);
      const { send } = container.client.users;
      await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
      const dm = JSON.stringify(vi.mocked(send).mock.calls);
      expect(dm).toContain('someone restored themselves');
      expect(dm).toContain(actorId);
      expect(dm).toContain(ownerId);
    });

    it('works through the slash command too', async () => {
      expect(await run('restore', { user: user(actorId) }, actorId)).toContain(
        'no longer quarantined',
      );
    });

    it('refuses a quarantined administrator below another staff role', async () => {
      const higher = nukeRole('300000000000000011', 8);
      world.guild.roles.cache.set(higher.id, higher);
      world.other.roles.cache.set(higher.id, higher);
      expect(await prefix(['restore'])).toContain(antinukeAccessDenied);
      expect(isQuarantined(container.db, guildId, actorId)).toBe(true);
    });

    it('ignores a higher role only bots hold, once every member is known', async () => {
      const bots = nukeRole('300000000000000011', 12);
      world.guild.roles.cache.set(bots.id, bots);
      world.bot.roles.cache.set(bots.id, bots);
      const count = vi.spyOn(world.guild, 'memberCount', 'get').mockReturnValue(99);
      expect(await prefix(['restore'])).toContain(antinukeAccessDenied);
      count.mockRestore();
      expect(await prefix(['restore'])).toContain('no longer quarantined');
    });

    it('still ranks them below someone else whose higher role a quarantine took', async () => {
      const higher = nukeRole('300000000000000011', 8, PermissionFlagsBits.Administrator);
      world.guild.roles.cache.set(higher.id, higher);
      const key = { guildId, userId: otherId, roleId: higher.id };
      beginQuarantine(container.db, { guildId, userId: otherId, roleIds: [higher.id], now: 1 });
      setQuarantineRoleStatus(container.db, key, 'removed');
      expect(await prefix(['restore'])).toContain(antinukeAccessDenied);
    });

    it('lets a new quarantine take back what an unfinished restore gave', async () => {
      const { staff, mods } = world.roles;
      world.addRole.mockImplementation(async ({ user: id, role }) => {
        if (role === staff.id) throw apiError(50013, 403);
        world.actor.roles.cache.set(mods.id, mods);
        return id;
      });
      expect(await prefix(['restore'])).toContain('You are still quarantined');
      expect(world.actor.roles.cache.has(mods.id)).toBe(true);
      await respondToNuke(
        world.guild as never,
        actorId,
        thresholdBurst,
        antinukeSettings(container.db, guildId),
      );
      expect(world.actor.roles.cache.has(mods.id)).toBe(false);
    });

    it('does not alert again for a retry that gives nothing back', async () => {
      world.roles.mods.position = 11;
      world.roles.staff.position = 12;
      expect(await prefix(['restore'])).toContain('You are still quarantined');
      expect(logMod).not.toHaveBeenCalled();
      expect(container.client.users.send).not.toHaveBeenCalled();
    });

    it('ends a quarantine whose Administrator can never come back', async () => {
      container.db.$client.prepare("UPDATE antinuke_quarantine_roles SET status = 'pending'").run();
      expect(await prefix(['restore'])).toContain('no longer quarantined');
    });

    it('keeps the quarantine while their highest role is missing, even with Administrator', async () => {
      const { staff, mods } = world.roles;
      mods.permissions.add(PermissionFlagsBits.Administrator);
      world.other.roles.cache.set(staff.id, staff);
      world.addRole.mockImplementation(async ({ user: id, role }) => {
        if (role === staff.id) throw apiError(50013, 403);
        world.actor.roles.cache.set(mods.id, mods);
        return id;
      });
      expect(await prefix(['restore'])).toContain('You are still quarantined');
      expect(isQuarantined(container.db, guildId, actorId)).toBe(true);
    });

    it('logs and DMs the owner when it stops after giving a role back', async () => {
      const { staff, mods } = world.roles;
      world.addRole.mockImplementationOnce(async ({ user: id }) => {
        world.actor.roles.cache.set(staff.id, staff);
        const higher = nukeRole('300000000000000011', 8);
        world.guild.roles.cache.set(higher.id, higher);
        world.other.roles.cache.set(higher.id, higher);
        return id;
      });
      expect(await prefix(['restore'])).toContain('the restore stopped');
      expect(world.actor.roles.cache.has(mods.id)).toBe(false);
      expect(isQuarantined(container.db, guildId, actorId)).toBe(true);
      expect(vi.mocked(logMod).mock.calls[0]?.[1]).toMatchObject({
        kept: 'stopped',
        added: [staff.id],
      });
      expect(container.client.users.send).toHaveBeenCalledOnce();
    });

    it.each([
      ['rejoined', Date.now() + 60_000],
      ['has an unknown join date', null],
    ])('does not count the taken roles of someone who %s', async (_name, joined) => {
      world.actor.joinedTimestamp = joined;
      expect(await prefix(['restore'])).toContain(antinukeAccessDenied);
      expect(world.addRole).not.toHaveBeenCalled();
      expect(isQuarantined(container.db, guildId, actorId)).toBe(true);
    });

    it.each([[[]], [['disable']], [['restore', `<@${otherId}>`]]])(
      'only answers a hint to ?antinuke %j',
      async (words) => {
        expect(await prefix(words)).toContain(antinukePrefixHint('?'));
        expect(isQuarantined(container.db, guildId, actorId)).toBe(true);
      },
    );

    it('never acts on any other words', async () => {
      world.guild.fetch.mockClear();
      await fc.assert(
        fc.property(
          fc
            .array(fc.oneof(fc.constantFrom('restore', 'RESTORE', 'trust'), fc.string()))
            .filter((words) => words.length !== 1 || words[0]?.toLowerCase() !== 'restore'),
          async (words) => {
            expect(await prefix(words)).toContain(antinukePrefixHint('?'));
          },
        ),
        { numRuns: 100 },
      );
      expect(world.guild.fetch).not.toHaveBeenCalled();
      expect(isQuarantined(container.db, guildId, actorId)).toBe(true);
    });

    it('refuses a plain member', async () => {
      world.guild.fetch.mockClear();
      expect(await prefix(['restore'], otherId)).toContain("You aren't quarantined");
      expect(world.guild.fetch).not.toHaveBeenCalled();
      beginQuarantine(container.db, { guildId, userId: otherId, roleIds: [], now: 1 });
      expect(await prefix(['restore'], otherId)).toContain(antinukeAccessDenied);
    });

    it('ignores a DM', async () => {
      const reply = vi.fn();
      await antinukePrefixCommand({ guild: null, author: { id: actorId }, reply } as never, [
        'restore',
      ]);
      expect(reply).not.toHaveBeenCalled();
    });
  });

  it('lets an owner quarantined before they received the server restore themselves', async () => {
    beginQuarantine(container.db, { guildId, userId: ownerId, roleIds: [], now: 1 });
    expect(await run('restore', { user: user(ownerId) })).toContain('no longer quarantined');
    expect(isQuarantined(container.db, guildId, ownerId)).toBe(false);
  });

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

  it('shows current moderator permissions for roles given back, already held and skipped', async () => {
    const { staff, mods, high } = world.roles;
    const deleted = '300000000000000077';
    world.actor.roles.cache.delete(staff.id);
    world.actor.roles.cache.delete(high.id);
    mods.permissions.remove(PermissionFlagsBits.ManageMessages);
    beginQuarantine(container.db, {
      guildId,
      userId: actorId,
      roleIds: [staff.id, mods.id, high.id, deleted],
      now: 1,
    });
    for (const roleId of [staff.id, mods.id, high.id, deleted]) {
      markQuarantineRoleAttempt(container.db, { guildId, userId: actorId, roleId }, 1);
    }
    world.addRole.mockImplementationOnce(async ({ user: id }) => {
      staff.permissions.bitfield = PermissionFlagsBits.ManageWebhooks;
      world.actor.roles.cache.set(staff.id, staff);
      return id;
    });

    const reply = await run('restore', { user: user(actorId) });
    expect(reply).toContain(`**Given back:** <@&${staff.id}> (Manage Webhooks)`);
    expect(reply).toContain(`**Already held:** <@&${mods.id}> (no moderator permissions)`);
    expect(reply).toContain(`**Not given back:** <@&${high.id}> (Administrator)`);
    expect(reply).toContain(`Role ${deleted} (current permissions unavailable)`);
    expect(reply).not.toContain('Ban Members');
    expect(world.addRole).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ role: staff.id }),
    );
  });

  it('checks the bot’s current permissions before each role write', async () => {
    quarantined();
    world.addRole.mockImplementationOnce(async ({ user: id }) => {
      world.bot.permissions.remove(PermissionFlagsBits.ManageRoles);
      return id;
    });
    const reply = await run('restore', { user: user(actorId) });
    expect(world.addRole).toHaveBeenCalledOnce();
    expect(reply).toContain(`**Not given back:** <@&${world.roles.mods.id}> (Manage Messages)`);
    expect(reply).toContain('I need the Manage Roles permission');
  });

  it('restores an attempted removal but not a plan or an ambiguous legacy pending removal', async () => {
    const { staff, mods, plain } = world.roles;
    plain.permissions.add(PermissionFlagsBits.ManageMessages);
    beginQuarantine(container.db, {
      guildId,
      userId: actorId,
      roleIds: [staff.id, mods.id, plain.id],
      now: 1,
    });
    markQuarantineRoleAttempt(container.db, { guildId, userId: actorId, roleId: staff.id }, 1);
    container.db.$client
      .prepare("UPDATE antinuke_quarantine_roles SET status = 'pending' WHERE role_id = ?")
      .run(plain.id);
    for (const role of [staff, mods, plain]) world.actor.roles.cache.delete(role.id);
    const reply = await run('restore', { user: user(actorId) });
    expect(world.addRole).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ role: staff.id }),
    );
    expect(reply).toContain("the old quarantine didn't record an attempt");
    expect(isQuarantined(container.db, guildId, actorId)).toBe(false);
  });

  it('keeps the quarantine when ownership changes while a restore write is queued', async () => {
    quarantined();
    world.beforeRoleDispatch.mockImplementationOnce(async () => {
      world.guild.ownerId = otherId;
    });
    expect(await run('restore', { user: user(actorId) })).toContain('The restore stopped');
    expect(world.addRole).not.toHaveBeenCalled();
    expect(isQuarantined(container.db, guildId, actorId)).toBe(true);
    expect(logMod).not.toHaveBeenCalled();
  });

  it('stops after a transfer between role writes and lets the current owner finish', async () => {
    quarantined();
    const { staff, mods } = world.roles;
    world.addRole.mockImplementationOnce(async ({ user: id }) => {
      world.actor.roles.cache.set(staff.id, staff);
      world.guild.ownerId = otherId;
      return id;
    });
    expect(await run('restore', { user: user(actorId) })).toContain('The restore stopped');
    expect(world.addRole).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ role: staff.id }),
    );
    expect(isQuarantined(container.db, guildId, actorId)).toBe(true);
    expect(logMod).not.toHaveBeenCalled();

    expect(await run('restore', { user: user(actorId) }, otherId)).toContain(
      'no longer quarantined',
    );
    expect(world.addRole.mock.calls.map(([options]) => options.role)).toEqual([staff.id, mods.id]);
  });

  it('refuses restore during the quarantine member read and shows its pending writes as live', async () => {
    await run('enable');
    const startedRead = signal();
    const finishRead = signal();
    const startedRemoval = signal();
    const finishRemoval = signal();
    let firstRead = true;
    world.fetch.mockImplementation(async ({ user: id }) => {
      if (id !== actorId) return world.bot;
      if (!firstRead) return world.actor;
      firstRead = false;
      startedRead.resolve();
      await finishRead.promise;
      return world.actor;
    });
    world.removeRole.mockImplementationOnce(async ({ user: id }) => {
      startedRemoval.resolve();
      await finishRemoval.promise;
      return id;
    });
    const response = respondToNuke(
      world.guild as never,
      actorId,
      thresholdBurst,
      antinukeSettings(container.db, guildId),
    );
    await Promise.race([startedRead.promise, response]);
    try {
      expect(await run('restore', { user: user(actorId) })).toContain('still running');
      finishRead.resolve();
      await Promise.race([startedRemoval.promise, response]);
      const status = await run('status');
      expect(status).toContain(`**Role removals in progress:** <@${actorId}>`);
      expect(status).not.toContain('interrupted quarantine');
      expect(await run('restore', { user: user(actorId) })).toContain('still running');
      expect(world.addRole).not.toHaveBeenCalled();
    } finally {
      finishRead.resolve();
      finishRemoval.resolve();
      await response;
    }
    expect(world.removeRole).toHaveBeenCalledTimes(2);
  });

  it('allows one restore and no competing quarantine before the first member read finishes', async () => {
    await run('enable');
    quarantined();
    const startedRead = signal();
    const finishRead = signal();
    let firstRead = true;
    world.fetch.mockImplementation(async ({ user: id }) => {
      if (id !== actorId) return world.bot;
      if (!firstRead) return world.actor;
      firstRead = false;
      startedRead.resolve();
      await finishRead.promise;
      return world.actor;
    });
    const restore = run('restore', { user: user(actorId) });
    await Promise.race([startedRead.promise, restore]);
    try {
      expect(await run('restore', { user: user(actorId) })).toContain('still running');
      await respondToNuke(
        world.guild as never,
        actorId,
        thresholdBurst,
        antinukeSettings(container.db, guildId),
      );
      expect(world.removeRole).not.toHaveBeenCalled();
    } finally {
      finishRead.resolve();
      await restore;
    }
    expect(await restore).toContain('no longer quarantined');
    expect(world.addRole.mock.calls.map(([{ role }]) => role)).toEqual([
      world.roles.staff.id,
      world.roles.mods.id,
    ]);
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
