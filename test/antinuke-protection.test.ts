import { container } from '@sapphire/framework';
import { AuditLogEvent, Events, PermissionFlagsBits, PermissionsBitField } from 'discord.js';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import { closeDatabase } from '../src/db/index.js';
import {
  antinukeHierarchyDelayMs,
  beginQuarantine,
  clearAntinukeProtection,
  heldBackRoleIds,
  markQuarantineRoleAttempt,
  restoreQuarantine,
  setAntinukeSettings,
  setQuarantineRoleStatus,
} from '../src/features/antinuke/index.js';
import { admitLaterModEvent } from '../src/features/moderation/message-budget.js';
import { setLogChannel } from '../src/features/settings/store.js';
import {
  auditEntry,
  makeNukeWorld,
  type NukeRole,
  type NukeWorld,
  nukeIds,
  nukeRole,
  stubNukeClient,
} from './support/antinuke.js';
import { testDatabase } from './support/db.js';
import { testEnv } from './support/env.js';

const { guildId, ownerId, botId, actorId, otherId, logChannelId } = nukeIds;
const { Administrator, ViewAuditLog } = PermissionFlagsBits;
const noPings = { parse: [], repliedUser: false };
let client: ReturnType<typeof createClient>;
let world: NukeWorld;
let notices: ReturnType<typeof stubNukeClient>;

beforeAll(async () => {
  client = createClient(testEnv);
  await client.stores.load();
});

afterAll(async () => {
  await client.destroy();
});

beforeEach(() => {
  vi.useFakeTimers();
  container.db = testDatabase();
  container.logger = { warn: vi.fn(), error: vi.fn(), info: vi.fn() } as never;
  notices = stubNukeClient();
  world = makeNukeWorld();
  // Like discord.js, derive the bot's effective access from its current role membership.
  Object.defineProperty(world.bot, 'permissions', {
    get: () =>
      new PermissionsBitField([
        world.everyone.permissions.bitfield,
        ...[...world.bot.roles.cache.values()].map((role) => role.permissions.bitfield),
      ]),
  });
  world.botRole.permissions.add(ViewAuditLog);
  setAntinukeSettings(
    container.db,
    guildId,
    { enabled: true, threshold: 5, windowSeconds: 60, mode: 'quarantine' },
    1,
  );
  setLogChannel(container.db, guildId, 'mod', logChannelId, 1);
});

afterEach(() => {
  clearAntinukeProtection(guildId);
  closeDatabase(container.db);
  vi.useRealTimers();
});

function available() {
  world.guild.available = true;
  client.emit(Events.GuildAvailable, world.guild as never);
}

function roleUpdate(role: NukeRole) {
  const current = { ...role, guild: world.guild } as never;
  client.emit(Events.GuildRoleUpdate, current, current);
}

const dms = () =>
  notices.userSend.mock.calls.map(([, payload]) =>
    JSON.stringify((payload as { components?: { toJSON(): unknown }[] }).components?.[0]?.toJSON()),
  );
const logText = () => notices.logSend.mock.calls.map(([body]) => JSON.stringify(body));

function changedOwnRoles() {
  const bot = { ...world.bot, guild: world.guild, user: { id: botId, bot: true } } as never;
  client.emit(Events.GuildMemberUpdate, bot, bot);
}

describe('anti-nuke protection changes', () => {
  it('reports loss of an Administrator role but only the effective permission actually lost', () => {
    world.botRole.permissions.add(Administrator);
    const audit = nukeRole('300000000000000010', 2, ViewAuditLog);
    world.bot.roles.cache.set(audit.id, audit);
    world.guild.roles.cache.set(audit.id, audit);
    available();
    while (admitLaterModEvent(guildId, 'audit')) {}

    world.bot.roles.cache.delete(world.botRole.id);
    changedOwnRoles();

    expect(dms()).toHaveLength(1);
    expect(dms()[0]).toContain('**Effective permissions lost:** Manage Roles.');
    expect(dms()[0]).not.toContain('View Audit Log');
    expect(dms()[0]).toContain(world.botRole.name);
    expect(logText()[0]).toContain('Anti-nuke: bot access reduced');
    expect(notices.logSend).toHaveBeenCalledWith(
      expect.objectContaining({ allowedMentions: noPings }),
    );
    expect(notices.userSend).toHaveBeenCalledWith(
      ownerId,
      expect.objectContaining({ allowedMentions: noPings }),
    );
  });

  it('notices deletion of a held role before any member update', () => {
    available();
    world.guild.roles.cache.delete(world.botRole.id);
    world.bot.roles.cache.delete(world.botRole.id);
    client.emit(Events.GuildRoleDelete, { ...world.botRole, guild: world.guild } as never);

    expect(dms()).toHaveLength(1);
    expect(dms()[0]).toContain('**Effective permissions lost:** View Audit Log, Manage Roles.');
    expect(dms()[0]).toContain(world.botRole.name);
  });

  it('coalesces intermediate positions without suppressing an isolated permission loss', async () => {
    available();
    const { staff, mods } = world.roles;
    staff.position = 11;
    roleUpdate(staff);
    world.botRole.position = 13;
    roleUpdate(world.botRole);
    world.botRole.permissions.remove(ViewAuditLog);
    roleUpdate(world.botRole);

    expect(dms()).toHaveLength(1);
    expect(dms()[0]).toContain('**Effective permissions lost:** View Audit Log.');
    await vi.advanceTimersByTimeAsync(antinukeHierarchyDelayMs);
    expect(dms()).toHaveLength(1);

    staff.position = 16;
    roleUpdate(staff);
    mods.position = 15;
    roleUpdate(mods);
    await vi.advanceTimersByTimeAsync(antinukeHierarchyDelayMs);
    expect(dms()).toHaveLength(2);
    expect(dms()[1]).toContain('role hierarchy worsened');
    expect(dms()[1]).toContain(staff.name);
    expect(dms()[1]).toContain(mods.name);
    expect(logText()[1]).toContain('role hierarchy worsened');
  });

  it('reseeds after an outage and only sends a departure DM for GuildDelete', async () => {
    available();
    world.roles.staff.position = 11;
    roleUpdate(world.roles.staff);
    world.guild.available = false;
    client.emit(Events.GuildUnavailable, world.guild as never);
    await vi.advanceTimersByTimeAsync(antinukeHierarchyDelayMs);
    expect(dms()).toEqual([]);

    world.botRole.permissions.remove(ViewAuditLog);
    available();
    roleUpdate(world.botRole);
    await vi.advanceTimersByTimeAsync(antinukeHierarchyDelayMs);
    expect(dms()).toEqual([]);
    expect(logText()).toEqual([]);

    notices.userSend.mockRejectedValueOnce(new Error('Cannot send messages to this user'));
    client.emit(Events.GuildDelete, world.guild as never);
    await vi.advanceTimersByTimeAsync(antinukeHierarchyDelayMs);
    expect(notices.userSend).toHaveBeenCalledOnce();
    expect(notices.userSend).toHaveBeenCalledWith(
      ownerId,
      expect.objectContaining({ allowedMentions: noPings }),
    );
    expect(dms()[0]).toContain('Tincazz was removed or the server was deleted');
    expect(world.guild.fetchOwner).not.toHaveBeenCalled();
    expect(world.fetch).not.toHaveBeenCalled();
    expect(logText()).toEqual([]);
    expect(container.logger.warn).toHaveBeenCalledWith(
      `Anti-nuke: could not DM the owner of ${guildId}`,
    );
  });
});

describe('held-back role audit alerts', () => {
  it('alerts on attributed regrants without undoing them or alerting on a restore echo', async () => {
    const { staff, mods, plain, high } = world.roles;
    beginQuarantine(container.db, {
      guildId,
      userId: actorId,
      roleIds: [staff.id, mods.id, plain.id, high.id],
      now: 1,
    });
    setQuarantineRoleStatus(
      container.db,
      { guildId, userId: actorId, roleId: staff.id },
      'removed',
    );
    setQuarantineRoleStatus(container.db, { guildId, userId: actorId, roleId: mods.id }, 'unknown');
    setQuarantineRoleStatus(
      container.db,
      { guildId, userId: actorId, roleId: plain.id },
      'refused',
    );
    markQuarantineRoleAttempt(container.db, { guildId, userId: actorId, roleId: high.id }, 1);
    // Disabling detection leaves the quarantine in effect.
    setAntinukeSettings(
      container.db,
      guildId,
      { enabled: false, threshold: 5, windowSeconds: 60, mode: 'quarantine' },
      2,
    );
    const entry = (
      executor: string,
      key: string,
      roles: NukeRole[],
      { targetId = actorId, reason = null }: { targetId?: string; reason?: string | null } = {},
    ) => ({
      ...auditEntry(executor, 3, AuditLogEvent.MemberRoleUpdate),
      targetId,
      reason,
      changes: [{ key, new: roles.map(({ id, name }) => ({ id, name })) }],
    });
    const emit = (row: ReturnType<typeof entry>) =>
      client.emit(Events.GuildAuditLogEntryCreate, row as never, world.guild as never);
    emit(entry(ownerId, '$remove', [staff]));
    emit(entry(ownerId, '$add', [plain]));
    emit(entry(ownerId, '$add', [staff], { targetId: otherId }));
    expect(dms()).toEqual([]);

    const manualGrant = entry(ownerId, '$add', [staff, high, plain]);
    emit(manualGrant);
    emit(manualGrant);
    emit(entry(otherId, '$add', [mods]));
    emit(entry(botId, '$add', [high], { reason: `role command by ${ownerId}` }));
    expect(dms()).toHaveLength(3);
    expect(dms()[0]).toContain(
      `actor \`${ownerId}\` added held-back roles to quarantined member \`${actorId}\``,
    );
    expect(dms()[0]).toContain(staff.name);
    expect(dms()[0]).toContain(high.name);
    expect(dms()[0]).not.toContain(plain.name);
    expect(dms()[1]).toContain(`actor \`${otherId}\``);
    expect(dms()[1]).toContain(mods.name);
    expect(dms()[2]).toContain(`actor Tincazz \`${botId}\``);
    expect(dms()[2]).not.toContain(ownerId);
    expect(logText()).toHaveLength(3);
    expect(logText()[0]).toContain('Anti-nuke: quarantined roles given back');
    expect(world.removeRole).not.toHaveBeenCalled();
    expect(heldBackRoleIds(container.db, guildId, actorId)).toEqual(
      new Set([staff.id, mods.id, high.id]),
    );

    world.actor.roles.cache.delete(staff.id);
    world.addRole.mockImplementationOnce(async ({ user, reason }) => {
      emit(entry(botId, '$add', [staff], { reason }));
      world.actor.roles.cache.set(staff.id, staff);
      return user;
    });
    await restoreQuarantine(world.guild as never, actorId);
    expect(world.actor.roles.cache.has(staff.id)).toBe(true);
    expect(dms()).toHaveLength(3);
  });
});
