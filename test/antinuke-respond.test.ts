import { setTimeout as sleep } from 'node:timers/promises';
import { container } from '@sapphire/framework';
import { AuditLogEvent, PermissionFlagsBits, RESTJSONErrorCodes } from 'discord.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { closeDatabase } from '../src/db/index.js';
import {
  type AntinukeSettings,
  beginQuarantine,
  heldBackRoleIds,
  isQuarantined,
  onAntinukeAuditEntry,
  quarantineRoles,
  respondToNuke,
  restoreQuarantine,
  setAntinukeSettings,
  setQuarantineRoleStatus,
  trust,
} from '../src/features/antinuke/index.js';
import { admitLaterModEvent } from '../src/features/moderation/message-budget.js';
import { setLogChannel } from '../src/features/settings/store.js';
import { createShutdown } from '../src/shutdown.js';
import {
  apiError,
  auditEntry,
  makeNukeWorld,
  type NukeWorld,
  nukeIds,
  signal,
  stubNukeClient,
} from './support/antinuke.js';
import { cardText } from './support/card.js';
import { testDatabase } from './support/db.js';

const { guildId, ownerId, botId, actorId, otherId, logChannelId } = nukeIds;
const t0 = 1_800_000_000_000;

let world: NukeWorld;
let logSend: ReturnType<typeof stubNukeClient>['logSend'];
let error: ReturnType<typeof vi.fn>;

function enable(settings: Partial<AntinukeSettings> = {}) {
  setAntinukeSettings(
    container.db,
    guildId,
    { enabled: true, threshold: 5, windowSeconds: 60, mode: 'quarantine', ...settings },
    1,
  );
}

/** Feeds `count` audit entries by `executor`, `gapMs` apart, and returns how many responses started. */
function burst(
  executor: string | null,
  count: number,
  { gapMs = 1000, start = t0, action = AuditLogEvent.MemberBanAdd } = {},
) {
  let started = 0;
  for (let i = 0; i < count; i++) {
    if (
      onAntinukeAuditEntry(auditEntry(executor, start + i * gapMs, action), world.guild as never)
    ) {
      started++;
    }
  }
  return started;
}

/** Lets a started response finish. */
async function settled() {
  for (let i = 0; i < 5; i++) await sleep(0);
}

const ownerDms = () => world.owner.send.mock.calls.map(([message]) => cardText(message));

beforeEach(() => {
  container.db = testDatabase();
  container.antinukeTracker = undefined;
  error = vi.fn();
  container.logger = { warn: vi.fn(), error, info: vi.fn(), debug: vi.fn() } as never;
  ({ logSend } = stubNukeClient());
  world = makeNukeWorld();
});

afterEach(() => {
  closeDatabase(container.db);
});

describe('what anti-nuke counts from the audit log', () => {
  it('responds once when one person passes the threshold in the window', async () => {
    enable({ mode: 'alert' });
    expect(burst(actorId, 4)).toBe(0);
    expect(burst(actorId, 10, { start: t0 + 4000 })).toBe(1);
    await settled();
    expect(world.owner.send).toHaveBeenCalledOnce();
    expect(ownerDms()[0]).toContain('5 bans in 60 seconds');
  });

  it('adds up bans, kicks, channel deletes and role deletes', async () => {
    enable({ mode: 'alert' });
    burst(actorId, 2);
    burst(actorId, 1, { start: t0 + 2000, action: AuditLogEvent.MemberKick });
    burst(actorId, 1, { start: t0 + 3000, action: AuditLogEvent.ChannelDelete });
    expect(burst(actorId, 1, { start: t0 + 4000, action: AuditLogEvent.RoleDelete })).toBe(1);
    await settled();
    expect(ownerDms()[0]).toContain('2 bans, 1 kick, 1 channel deleted and 1 role deleted');
  });

  it('counts a bulk prune once per audit ID, not once per removed member or delivery', async () => {
    enable({ mode: 'alert' });
    const prune = {
      ...auditEntry(actorId, t0, AuditLogEvent.MemberPrune),
      extra: { removed: 500, days: 7 },
    };
    for (let i = 0; i < 5; i++) {
      expect(onAntinukeAuditEntry(prune, world.guild as never)).toBe(false);
    }
    expect(burst(actorId, 4, { start: t0 + 1000 })).toBe(1);
    await settled();
    expect(ownerDms()[0]).toContain('1 member prune and 4 bans');
  });

  it.each([false, true])('alerts without quarantining a trusted actor (bot: %s)', async (bot) => {
    enable();
    world.actor.user.bot = bot;
    trust(container.db, guildId, actorId, 1);
    setLogChannel(container.db, guildId, 'mod', logChannelId, 1);
    expect(burst(actorId, 5)).toBe(1);
    await vi.waitFor(() => expect(world.owner.send).toHaveBeenCalledOnce());
    expect(isQuarantined(container.db, guildId, actorId)).toBe(false);
    expect(world.removeRole).not.toHaveBeenCalled();
    const card = JSON.stringify(logSend.mock.calls[0]?.[0]);
    expect(card).toContain('Anti-nuke: alert');
    expect(card).toContain('Trusted actor');
    expect(ownerDms()[0]).toContain('Trusted actor');
    expect(ownerDms()[0]).toContain('5 bans in 60 seconds');
  });

  describe('false positives', () => {
    it('is off until enabled', () => {
      expect(burst(actorId, 20)).toBe(0);
      enable();
      setAntinukeSettings(
        container.db,
        guildId,
        { enabled: false, threshold: 5, windowSeconds: 60, mode: 'quarantine' },
        2,
      );
      expect(burst(actorId, 20)).toBe(0);
    });

    it('never counts the owner, this bot or an unknown executor', () => {
      enable();
      expect(burst(ownerId, 20)).toBe(0);
      expect(burst(botId, 20)).toBe(0);
      expect(burst(null, 20)).toBe(0);
    });

    it('ignores one below the threshold, and the same number spread past the window', () => {
      enable();
      expect(burst(actorId, 4)).toBe(0);
      // By the entries' own times, 20 seconds apart, even if they arrive together.
      expect(burst(otherId, 12, { gapMs: 20_000 })).toBe(0);
    });

    it('counts a repeated entry once', () => {
      enable();
      for (let i = 0; i < 10; i++) {
        onAntinukeAuditEntry(
          auditEntry(actorId, t0, AuditLogEvent.MemberBanAdd, 'same'),
          world.guild as never,
        );
      }
      expect(burst(actorId, 3, { start: t0 + 1 })).toBe(0);
    });

    it('ignores unrelated audit entries', () => {
      enable();
      for (const action of [
        AuditLogEvent.MemberBanRemove,
        AuditLogEvent.MemberUpdate,
        AuditLogEvent.MemberRoleUpdate,
        AuditLogEvent.ChannelCreate,
        AuditLogEvent.ChannelUpdate,
        AuditLogEvent.MessageDelete,
        AuditLogEvent.MessageBulkDelete,
      ]) {
        expect(burst(actorId, 10, { action })).toBe(0);
      }
    });

    it('keeps different people and servers apart', () => {
      enable();
      setAntinukeSettings(
        container.db,
        '999',
        { enabled: true, threshold: 5, windowSeconds: 60, mode: 'alert' },
        1,
      );
      expect(burst(actorId, 4)).toBe(0);
      expect(burst(otherId, 4)).toBe(0);
      const elsewhere = { ...world.guild, id: '999' };
      for (let i = 0; i < 4; i++) {
        expect(onAntinukeAuditEntry(auditEntry(actorId, t0 + i), elsewhere as never)).toBe(false);
      }
    });
  });
});

describe('quarantine', () => {
  it('saves then removes only the dangerous roles it can, and names the rest', async () => {
    enable();
    const { staff, mods, plain, high, managed } = world.roles;
    const savedFirst: boolean[] = [];
    world.removeRole.mockImplementation(async ({ user, role }) => {
      savedFirst.push(
        quarantineRoles(container.db, guildId, user).some(
          (row) => row.roleId === role && row.status === 'attempted',
        ),
      );
      world.actor.roles.cache.delete(role);
      return user;
    });
    world.everyone.permissions.add(PermissionFlagsBits.MentionEveryone);
    setLogChannel(container.db, guildId, 'mod', logChannelId, 1);
    expect(burst(actorId, 5)).toBe(1);
    await vi.waitFor(() => expect(world.owner.send).toHaveBeenCalledOnce());

    const removed = world.removeRole.mock.calls.map(([options]) => options.role).sort();
    expect(removed).toEqual([staff.id, mods.id].sort());
    expect(savedFirst).toEqual([true, true]);
    for (const [options] of world.removeRole.mock.calls) {
      expect(options.reason.startsWith('Tincazz anti-nuke')).toBe(true);
    }
    expect(world.actor.roles.cache.has(plain.id)).toBe(true);
    expect(isQuarantined(container.db, guildId, actorId)).toBe(true);
    expect(quarantineRoles(container.db, guildId, actorId)).toEqual(
      [
        { roleId: staff.id, status: 'removed' },
        { roleId: mods.id, status: 'removed' },
      ].sort((a, b) => a.roleId.localeCompare(b.roleId)),
    );

    const card = JSON.stringify(logSend.mock.calls[0]?.[0]);
    expect(card).toContain('Anti-nuke: quarantined');
    expect(card).toContain('**Automatic:** Tincazz acted on its own');
    expect(card).toContain(`<@&${staff.id}>`);
    expect(card).toContain(`At or above my highest role:** <@&${high.id}>`);
    expect(card).toContain(`Managed by an integration:** <@&${managed.id}>`);
    expect(card).toContain('Mention Everyone');
    const dm = ownerDms()[0] ?? '';
    expect(dm).toContain('Nuke Test');
    expect(dm).toContain(`**${high.name}**`);
    expect(dm).not.toContain('<@&');
  });

  it.each(['trust', 'owner', 'disabled', 'alert-mode'] as const)(
    'skips quarantine when %s changes during the member reads',
    async (change) => {
      enable();
      setLogChannel(container.db, guildId, 'mod', logChannelId, 1);
      const read = signal();
      world.fetch.mockImplementationOnce(async () => {
        await read.promise;
        return world.actor;
      });
      expect(burst(actorId, 5)).toBe(1);
      let recipient = world.owner;
      let reason: string;
      switch (change) {
        case 'trust':
          trust(container.db, guildId, actorId, 2);
          reason = 'Trusted actor';
          break;
        case 'owner':
          world.guild.ownerId = actorId;
          recipient = world.actor;
          world.guild.fetchOwner.mockResolvedValue(recipient);
          reason = 'because they own the server';
          break;
        case 'disabled':
        case 'alert-mode':
          enable(change === 'disabled' ? { enabled: false } : { mode: 'alert' });
          reason = 'quarantine was turned off';
          break;
      }
      read.resolve();
      await vi.waitFor(() => expect(recipient.send).toHaveBeenCalledOnce());
      expect(cardText(recipient.send.mock.calls[0]?.[0])).toContain(reason);
      expect(JSON.stringify(logSend.mock.calls[0]?.[0])).toContain(reason);
      expect(world.removeRole).not.toHaveBeenCalled();
      expect(isQuarantined(container.db, guildId, actorId)).toBe(false);
    },
  );

  it.each([
    { change: 'trust', prior: false, why: 'this actor became trusted' },
    { change: 'trust', prior: true, why: 'this actor became trusted' },
    { change: 'alert', prior: false, why: 'quarantine was turned off' },
    { change: 'disabled', prior: true, why: 'quarantine was turned off' },
  ] as const)(
    'stops unsent role removals on $change (second role from prior quarantine: $prior)',
    async ({ change, prior, why }) => {
      enable();
      setLogChannel(container.db, guildId, 'mod', logChannelId, 1);
      const { staff, mods } = world.roles;
      if (prior) {
        beginQuarantine(container.db, { guildId, userId: actorId, roleIds: [mods.id], now: 1 });
        setQuarantineRoleStatus(
          container.db,
          { guildId, userId: actorId, roleId: mods.id },
          'removed',
        );
      }
      const sent = signal();
      const accepted = signal();
      world.removeRole.mockImplementationOnce(async ({ user, role }) => {
        sent.resolve();
        await accepted.promise;
        world.actor.roles.cache.delete(role);
        return user;
      });
      expect(burst(actorId, 5)).toBe(1);
      await sent.promise;
      if (change === 'trust') trust(container.db, guildId, actorId, 2);
      else enable(change === 'alert' ? { mode: 'alert' } : { enabled: false });
      accepted.resolve();
      await vi.waitFor(() => expect(world.owner.send).toHaveBeenCalledOnce());
      expect(world.removeRole).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ user: actorId, role: staff.id }),
      );
      expect(world.actor.roles.cache.has(mods.id)).toBe(true);
      expect(quarantineRoles(container.db, guildId, actorId)).toContainEqual({
        roleId: staff.id,
        status: 'removed',
      });
      expect(heldBackRoleIds(container.db, guildId, actorId)).toEqual(
        new Set(prior ? [staff.id, mods.id] : [staff.id]),
      );
      expect(
        quarantineRoles(container.db, guildId, actorId).find((row) => row.roleId === mods.id),
      ).toEqual(prior ? { roleId: mods.id, status: 'removed' } : undefined);
      expect(ownerDms()[0]).toContain('Quarantine stopped');
      expect(ownerDms()[0]).toContain(why);
      expect(ownerDms()[0]).toContain('No further removals were sent');
      expect(JSON.stringify(logSend.mock.calls[0]?.[0])).toContain(`Quarantine stopped:** ${why}`);
    },
  );

  it.each([
    'higher hierarchy',
    'managed role',
    'missing Manage Roles',
    'member left',
    'role deleted',
    'role no longer held',
    'permissions no longer dangerous',
  ])('revalidates %s after a prior removal', async (change) => {
    enable();
    const { staff, mods } = world.roles;
    world.removeRole.mockImplementationOnce(async ({ user: id }) => {
      world.actor.roles.cache.delete(staff.id);
      switch (change) {
        case 'higher hierarchy':
          mods.position = world.botRole.position;
          break;
        case 'managed role':
          mods.managed = true;
          break;
        case 'missing Manage Roles':
          world.bot.permissions.remove(PermissionFlagsBits.ManageRoles);
          break;
        case 'member left':
          world.members.delete(actorId);
          break;
        case 'role deleted':
          world.guild.roles.cache.delete(mods.id);
          break;
        case 'role no longer held':
          world.actor.roles.cache.delete(mods.id);
          break;
        case 'permissions no longer dangerous':
          mods.permissions.bitfield = 0n;
          break;
      }
      return id;
    });
    expect(burst(actorId, 5)).toBe(1);
    await vi.waitFor(() => expect(world.owner.send).toHaveBeenCalledOnce());
    expect(world.removeRole).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ role: staff.id }),
    );
    expect(quarantineRoles(container.db, guildId, actorId)).toEqual([
      { roleId: staff.id, status: 'removed' },
    ]);
  });

  it('does not record a queued role as attempted or remove it after an ownership transfer', async () => {
    enable();
    const { staff, mods } = world.roles;
    world.beforeRoleDispatch.mockImplementationOnce(async () => {
      expect(quarantineRoles(container.db, guildId, actorId)).toEqual([
        { roleId: staff.id, status: 'planned' },
        { roleId: mods.id, status: 'planned' },
      ]);
      world.guild.ownerId = actorId;
      world.guild.fetchOwner.mockResolvedValue(world.actor);
    });
    expect(burst(actorId, 5)).toBe(1);
    await vi.waitFor(() => expect(world.actor.send).toHaveBeenCalledOnce());
    expect(world.removeRole).not.toHaveBeenCalled();
    expect(heldBackRoleIds(container.db, guildId, actorId)).toEqual(new Set());
    expect(cardText(world.actor.send.mock.calls[0]?.[0])).toContain('became the server owner');
  });

  it('treats a Discord 429 as refused and does not replay the removal', async () => {
    enable();
    const { staff, mods } = world.roles;
    world.removeRole.mockRejectedValueOnce(apiError(RESTJSONErrorCodes.MissingPermissions, 429));
    expect(burst(actorId, 5)).toBe(1);
    await vi.waitFor(() => expect(world.owner.send).toHaveBeenCalledOnce());
    expect(world.removeRole.mock.calls.map(([options]) => options.role)).toEqual([
      staff.id,
      mods.id,
    ]);
    expect(quarantineRoles(container.db, guildId, actorId)).toEqual([
      { roleId: staff.id, status: 'refused' },
      { roleId: mods.id, status: 'removed' },
    ]);
  });

  it('keeps a durable attempt if saving the result fails, but does not send an unsaved attempt', async () => {
    enable();
    const { staff, mods } = world.roles;
    container.db.$client.exec(`
      CREATE TRIGGER fail_quarantine_status BEFORE UPDATE ON antinuke_quarantine_roles
      WHEN NEW.status = 'removed' OR (NEW.status = 'attempted' AND NEW.role_id = '${mods.id}')
      BEGIN SELECT RAISE(ABORT, 'simulated save failure'); END;
    `);
    expect(burst(actorId, 5)).toBe(1);
    await vi.waitFor(() => expect(world.owner.send).toHaveBeenCalledOnce());
    expect(world.removeRole).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ role: staff.id }),
    );
    expect(world.actor.roles.cache.has(mods.id)).toBe(true);
    expect(quarantineRoles(container.db, guildId, actorId)).toEqual([
      { roleId: staff.id, status: 'attempted' },
    ]);
    expect(heldBackRoleIds(container.db, guildId, actorId)).toEqual(new Set([staff.id]));
  });

  it('records refusals and uncertain removals, and never sends a removal twice', async () => {
    enable();
    const { staff, mods } = world.roles;
    world.removeRole.mockImplementation(async ({ role }) => {
      if (role === staff.id) throw apiError(RESTJSONErrorCodes.MissingPermissions, 403);
      throw new Error('Discord did not confirm the moderation request (HTTP 503)');
    });
    burst(actorId, 5);
    await vi.waitFor(() => expect(world.owner.send).toHaveBeenCalledOnce());
    expect(world.removeRole).toHaveBeenCalledTimes(2);
    const statuses = Object.fromEntries(
      quarantineRoles(container.db, guildId, actorId).map(({ roleId, status }) => [roleId, status]),
    );
    expect(statuses).toEqual({ [staff.id]: 'refused', [mods.id]: 'unknown' });
    expect(heldBackRoleIds(container.db, guildId, actorId)).toEqual(new Set([mods.id]));
    expect(ownerDms()[0]).toContain('Discord refused to remove');
    expect(ownerDms()[0]).toContain("I won't try again");
  });

  it('preserves a previous uncertain removal rather than replaying it at the next burst', async () => {
    enable();
    const { staff, mods } = world.roles;
    beginQuarantine(container.db, { guildId, userId: actorId, roleIds: [staff.id], now: 1 });
    setQuarantineRoleStatus(
      container.db,
      { guildId, userId: actorId, roleId: staff.id },
      'unknown',
    );
    expect(burst(actorId, 5)).toBe(1);
    await vi.waitFor(() => expect(world.owner.send).toHaveBeenCalledOnce());
    expect(world.removeRole).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ role: mods.id }),
    );
    expect(quarantineRoles(container.db, guildId, actorId)).toContainEqual({
      roleId: staff.id,
      status: 'unknown',
    });
  });

  it('takes a removed role again when the member was given it back, and restore still returns it', async () => {
    enable();
    const { staff, mods } = world.roles;
    burst(actorId, 5);
    await vi.waitFor(() => expect(world.owner.send).toHaveBeenCalledOnce());
    expect(world.removeRole).toHaveBeenCalledTimes(2);

    world.actor.roles.cache.set(staff.id, staff);
    burst(actorId, 5, { start: t0 + 300_000 });
    await vi.waitFor(() => expect(world.owner.send).toHaveBeenCalledTimes(2));
    expect(world.removeRole).toHaveBeenCalledTimes(3);
    expect(world.removeRole).toHaveBeenLastCalledWith(expect.objectContaining({ role: staff.id }));
    expect(world.actor.roles.cache.has(staff.id)).toBe(false);
    expect(ownerDms()[1]).toContain(`**Removed:** **role-${staff.id}**`);
    expect(ownerDms()[1]).not.toContain('Skipped before sending');
    expect(quarantineRoles(container.db, guildId, actorId)).toEqual([
      { roleId: staff.id, status: 'removed' },
      { roleId: mods.id, status: 'removed' },
    ]);

    expect(await restoreQuarantine(world.guild as never, actorId)).toMatchObject({
      added: [staff.id, mods.id],
      skipped: [],
    });
    expect(isQuarantined(container.db, guildId, actorId)).toBe(false);
  });

  it('records the outcome of the second removal, so restore leaves a role Discord kept', async () => {
    enable();
    const { staff, mods } = world.roles;
    burst(actorId, 5);
    await vi.waitFor(() => expect(world.owner.send).toHaveBeenCalledOnce());
    world.actor.roles.cache.set(staff.id, staff);
    world.actor.roles.cache.set(mods.id, mods);
    world.removeRole.mockImplementation(async ({ role }) => {
      if (role === staff.id) throw apiError(RESTJSONErrorCodes.MissingPermissions, 403);
      throw new Error('Discord did not confirm the moderation request (HTTP 503)');
    });
    burst(actorId, 5, { start: t0 + 300_000 });
    await vi.waitFor(() => expect(world.owner.send).toHaveBeenCalledTimes(2));
    const statuses = [
      { roleId: staff.id, status: 'refused' },
      { roleId: mods.id, status: 'unknown' },
    ];
    expect(quarantineRoles(container.db, guildId, actorId)).toEqual(statuses);
    expect(world.removeRole).toHaveBeenCalledTimes(4);

    // The unconfirmed one is not sent a third time, though they still hold it.
    burst(actorId, 5, { start: t0 + 600_000 });
    await vi.waitFor(() => expect(world.owner.send).toHaveBeenCalledTimes(3));
    expect(world.removeRole.mock.calls.slice(4).map(([{ role }]) => role)).toEqual([staff.id]);
    expect(quarantineRoles(container.db, guildId, actorId)).toEqual(statuses);
  });

  it('is waited for by a shutdown, alert included', async () => {
    enable();
    const { staff, mods } = world.roles;
    const sent = signal();
    const accepted = signal();
    world.removeRole.mockImplementationOnce(async ({ user, role }) => {
      sent.resolve();
      await accepted.promise;
      world.actor.roles.cache.delete(role);
      return user;
    });
    burst(actorId, 5);
    await sent.promise;
    const close = vi.fn(async () => {
      expect(world.owner.send).toHaveBeenCalledOnce();
    });
    const stopping = createShutdown({
      logger: { info: () => {}, error: () => {} },
      stopIntake: async () => {},
      close,
      exit: () => {},
      drainMs: 5000,
      timeoutMs: 6000,
    })('SIGTERM', 0);
    await settled();
    expect(close).not.toHaveBeenCalled();
    accepted.resolve();
    await stopping;
    expect(close).toHaveBeenCalledOnce();
    expect(world.owner.send).toHaveBeenCalledOnce();
    expect(world.removeRole.mock.calls.map(([{ role }]) => role)).toEqual([staff.id, mods.id]);
  });

  it('removes nothing when the quarantine cannot be saved', async () => {
    enable();
    container.db.$client.exec('DROP TABLE antinuke_quarantine_roles');
    await respondToNuke(
      world.guild as never,
      actorId,
      { counts: { ban: 5 }, total: 5, firstAt: 0, lastAt: 0 },
      {
        enabled: true,
        threshold: 5,
        windowSeconds: 60,
        mode: 'quarantine',
      },
    );
    expect(world.removeRole).not.toHaveBeenCalled();
    expect(ownerDms()[0]).toContain("couldn't save the quarantine");
    expect(error.mock.calls.flat().join(' ')).not.toContain('antinuke_quarantine_roles');
  });

  it('still refuses their staff actions when their roles cannot be read', async () => {
    enable();
    world.fetch.mockRejectedValue(new Error('network'));
    burst(actorId, 5);
    await vi.waitFor(() => expect(world.owner.send).toHaveBeenCalledOnce());
    expect(world.removeRole).not.toHaveBeenCalled();
    expect(isQuarantined(container.db, guildId, actorId)).toBe(true);
    expect(ownerDms()[0]).toContain("couldn't read their roles");
  });

  it('has nothing to do for someone no longer in the server', async () => {
    enable();
    world.members.delete(actorId);
    burst(actorId, 5);
    await vi.waitFor(() => expect(world.owner.send).toHaveBeenCalledOnce());
    expect(isQuarantined(container.db, guildId, actorId)).toBe(false);
    expect(ownerDms()[0]).toContain('not in the server');
  });

  it('names the roles it needs Manage Roles for', async () => {
    enable();
    world.bot.permissions.remove(PermissionFlagsBits.ManageRoles);
    burst(actorId, 5);
    await vi.waitFor(() => expect(world.owner.send).toHaveBeenCalledOnce());
    expect(world.removeRole).not.toHaveBeenCalled();
    expect(ownerDms()[0]).toContain('I need Manage Roles to remove');
  });
});

describe('alert mode', () => {
  it('never touches roles', async () => {
    enable({ mode: 'alert' });
    burst(actorId, 5);
    await vi.waitFor(() => expect(world.owner.send).toHaveBeenCalledOnce());
    expect(world.removeRole).not.toHaveBeenCalled();
    expect(world.fetch).not.toHaveBeenCalled();
    expect(isQuarantined(container.db, guildId, actorId)).toBe(false);
    expect(ownerDms()[0]).toContain('nothing was changed');
    expect(ownerDms()[0]).toContain('**Automatic:**');
  });
});

describe('the alert', () => {
  it('reaches the owner with no mod log set', async () => {
    enable({ mode: 'alert' });
    burst(actorId, 5);
    await vi.waitFor(() => expect(world.owner.send).toHaveBeenCalledOnce());
    expect(logSend).not.toHaveBeenCalled();
  });

  it('alerts without starting a new quarantine while a restore role write holds the lock', async () => {
    enable();
    setLogChannel(container.db, guildId, 'mod', logChannelId, 1);
    const { staff } = world.roles;
    beginQuarantine(container.db, { guildId, userId: actorId, roleIds: [staff.id], now: 1 });
    setQuarantineRoleStatus(
      container.db,
      { guildId, userId: actorId, roleId: staff.id },
      'removed',
    );
    world.actor.roles.cache.delete(staff.id);
    const sent = signal();
    const accepted = signal();
    world.addRole.mockImplementationOnce(async ({ user }) => {
      sent.resolve();
      await accepted.promise;
      world.actor.roles.cache.set(staff.id, staff);
      return user;
    });

    const restoring = restoreQuarantine(world.guild as never, actorId);
    try {
      await sent.promise;
      expect(burst(actorId, 5)).toBe(1);
      await vi.waitFor(() => expect(world.owner.send).toHaveBeenCalledOnce());
      const log = JSON.stringify(logSend.mock.calls[0]?.[0]);
      expect(log).toContain('Anti-nuke: alert');
      expect(log).toContain('no new quarantine was attempted');
      expect(ownerDms()[0]).toContain('no new quarantine was attempted');
      expect(world.removeRole).not.toHaveBeenCalled();
      expect(quarantineRoles(container.db, guildId, actorId)).toEqual([
        { roleId: staff.id, status: 'removed' },
      ]);
    } finally {
      accepted.resolve();
      await restoring;
    }
    expect(world.actor.roles.cache.has(staff.id)).toBe(true);
    expect(isQuarantined(container.db, guildId, actorId)).toBe(false);
  });

  it("skips the mod log's rate budget", async () => {
    enable({ mode: 'alert' });
    setLogChannel(container.db, guildId, 'mod', logChannelId, 1);
    while (admitLaterModEvent(guildId, 'audit')) {}
    burst(actorId, 5);
    await vi.waitFor(() => expect(logSend).toHaveBeenCalledOnce());
    expect(JSON.stringify(logSend.mock.calls[0]?.[0])).toContain('Anti-nuke: alert');
  });

  it('goes to the mod log even when the owner cannot be DMed', async () => {
    enable({ mode: 'alert' });
    setLogChannel(container.db, guildId, 'mod', logChannelId, 1);
    world.owner.send.mockRejectedValue(new Error('Cannot send messages to this user'));
    burst(actorId, 5);
    await vi.waitFor(() => expect(logSend).toHaveBeenCalledOnce());
  });
});
