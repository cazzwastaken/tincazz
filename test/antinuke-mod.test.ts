import { container } from '@sapphire/framework';
import {
  MessageFlags,
  PermissionFlagsBits,
  PermissionsBitField,
  RESTJSONErrorCodes,
} from 'discord.js';
import { afterEach, beforeAll, beforeEach, describe, expect, it, type Mock, vi } from 'vitest';
import { createClient } from '../src/client.js';
import type { ModCommand } from '../src/commands/admin/mod.js';
import { closeDatabase, openDatabase } from '../src/db/index.js';
import {
  endQuarantine,
  isQuarantined,
  quarantinedStaffText,
  setAntinukeSettings,
  trust,
} from '../src/features/antinuke/index.js';
import { setEscalationRule } from '../src/features/moderation/escalation-rules.js';
import { signal, stubRoleDispatch } from './support/antinuke.js';
import { testEnv } from './support/env.js';
import { makeChatInput, makeUser } from './support/interaction.js';
import { apiError, makeModWorld, member, modIds } from './support/moderation.js';

const { guildId, actorId, botId, targetId } = modIds;
const { BanMembers } = PermissionFlagsBits;

let client: ReturnType<typeof createClient>;
let command: ModCommand;
let world: ReturnType<typeof makeModWorld>;
let owner: { send: ReturnType<typeof vi.fn> };
let removeRole: Mock<() => Promise<void>>;
let nextInteraction = 0;
let nextUser = 0;

beforeAll(async () => {
  client = createClient(testEnv);
  await client.stores.load();
  command = client.stores.get('commands').get('mod') as ModCommand;
  // Logged in, as far as anti-nuke can tell.
  Object.assign(client, { user: makeUser(botId, true) });
});

beforeEach(() => {
  container.db = openDatabase(':memory:');
  container.antinukeTracker = undefined;
  world = makeModWorld();
  owner = { send: vi.fn(async () => undefined) };
  removeRole = vi.fn(async () => undefined);
  const staffRole = {
    id: '100000000000000090',
    name: 'Staff',
    managed: false,
    permissions: new PermissionsBitField(BanMembers),
    comparePositionTo: (other: { position: number }) => 5 - other.position,
  };
  Object.assign(world.actor.roles, { cache: new Map([[staffRole.id, staffRole]]) });
  Object.assign(world.guild, {
    available: true,
    roles: {
      everyone: { permissions: new PermissionsBitField(0n) },
      cache: new Map([[staffRole.id, staffRole]]),
    },
    fetchOwner: vi.fn(async () => owner),
  });
  Object.assign(world.guild.members, {
    cache: world.members,
    me: world.bot,
    removeRole: stubRoleDispatch(guildId, removeRole).removeRole,
  });
  world.bot.permissions.add(PermissionFlagsBits.ManageRoles);
  setAntinukeSettings(
    container.db,
    guildId,
    { enabled: true, threshold: 3, windowSeconds: 60, mode: 'quarantine' },
    1,
  );
});

afterEach(() => {
  closeDatabase(container.db);
});

async function run(action: string, options: Record<string, unknown>): Promise<string> {
  const interaction = {
    ...makeChatInput(client, {
      commandName: 'mod',
      subcommand: action,
      userId: actorId,
      guild: world.guild,
      guildId,
      options,
    }),
    id: String(++nextInteraction),
    client: { user: makeUser(botId, true) },
  };
  await command.chatInputRun(interaction as never);
  expect(interaction.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
  return interaction.editReply.mock.calls[0]?.[0].content;
}

/** A new member to act on. */
function newMember() {
  const id = `1000000000000010${String(++nextUser).padStart(2, '0')}`;
  world.members.set(id, member(id, 2));
  return id;
}

const banById = () =>
  run('ban', { 'user-id': `1000000000000020${String(++nextUser).padStart(2, '0')}` });

async function noResponse() {
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(owner.send).not.toHaveBeenCalled();
  expect(removeRole).not.toHaveBeenCalled();
}

describe('staff actions through the bot', () => {
  it('count bans and kicks against the staff member, not the bot', async () => {
    await banById();
    await run('kick', { user: makeUser(newMember()) });
    await noResponse();
    await banById();
    await vi.waitFor(() => expect(owner.send).toHaveBeenCalledOnce());
    expect(owner.send.mock.calls[0]?.[0].content).toContain('2 bans and 1 kick');
    expect(owner.send.mock.calls[0]?.[0].content).toContain(`<@${actorId}>`);
    expect(removeRole).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ user: actorId, role: '100000000000000090' }),
    );
  });

  it.each([false, true])(
    'counts an uncertain kick but not a simultaneous refused ban (settlement fails: %s)',
    async (failSettlement) => {
      if (failSettlement) {
        container.db.$client.exec(`
          CREATE TRIGGER fail_case_finalization BEFORE UPDATE ON moderation_cases
          BEGIN SELECT RAISE(ABORT, 'simulated finalization failure'); END;
        `);
      }
      const entered = signal();
      const release = signal();
      let writes = 0;
      const write = (error: Error) => async () => {
        if (++writes === 2) entered.resolve();
        await release.promise;
        throw error;
      };
      await banById();
      world.banById.mockImplementationOnce(
        write(apiError(RESTJSONErrorCodes.MissingPermissions, 403)),
      );
      world.target.kick.mockImplementationOnce(write(new Error('Connection reset')));
      const refused = banById();
      const uncertain = run('kick', { user: makeUser(targetId), notify: false });
      const both = Promise.all([refused, uncertain]);
      try {
        await Promise.race([entered.promise, refused, uncertain]);
        expect(writes).toBe(2);
        await noResponse();
      } finally {
        release.resolve();
        await both;
      }
      const [banReply, kickReply] = await both;
      expect(banReply).toContain(failSettlement ? "couldn't save the result" : '**failed**');
      expect(kickReply).toContain(failSettlement ? "couldn't save the result" : '**unconfirmed**');
      await noResponse();

      await banById();
      await vi.waitFor(() => expect(owner.send).toHaveBeenCalledOnce());
      expect(owner.send.mock.calls[0]?.[0].content).toMatch(/2 bans and 1 kick|1 kick and 2 bans/u);
    },
  );

  it('uses when Discord was asked, not when the pre-kick DM started', async () => {
    const startedAt = Date.now();
    const time = vi.spyOn(Date, 'now').mockReturnValue(startedAt);
    const sending = signal();
    const delivered = signal();
    world.target.send.mockImplementationOnce(async () => {
      sending.resolve();
      await delivered.promise;
      return undefined;
    });
    const kick = run('kick', { user: makeUser(targetId), notify: true });
    try {
      await Promise.race([sending.promise, kick]);
      expect(world.target.send).toHaveBeenCalledOnce();
      expect(world.target.kick).not.toHaveBeenCalled();
      time.mockReturnValue(startedAt + 61_000);
      await banById();
      await banById();
      await noResponse();
      delivered.resolve();
      expect(await kick).toContain('Kicked');
      await vi.waitFor(() => expect(owner.send).toHaveBeenCalledOnce());
      expect(owner.send.mock.calls[0]?.[0].content).toContain('2 bans and 1 kick');
    } finally {
      delivered.resolve();
      await kick;
      time.mockRestore();
    }
  });

  it('counts a trusted moderator but only alerts', async () => {
    trust(container.db, guildId, actorId, 1);
    for (let i = 0; i < 3; i++) await banById();
    await vi.waitFor(() => expect(owner.send).toHaveBeenCalledOnce());
    expect(owner.send.mock.calls[0]?.[0].content).toContain('Trusted actor');
    expect(isQuarantined(container.db, guildId, actorId)).toBe(false);
    expect(removeRole).not.toHaveBeenCalled();
  });

  it('count kick and ban escalations against the warning moderator', async () => {
    setEscalationRule(container.db, guildId, { warnings: 1, action: 'kick', durationMs: null }, 1);
    for (let i = 0; i < 3; i++) {
      expect(
        await run('warn', { user: makeUser(newMember()), reason: 'x', notify: false }),
      ).toContain('Kicked');
    }
    await vi.waitFor(() => expect(owner.send).toHaveBeenCalledOnce());
    expect(owner.send.mock.calls[0]?.[0].content).toContain('3 kicks');
  });

  it('refuse a quarantined staff member until restore, but still show cases', async () => {
    for (let i = 0; i < 3; i++) await banById();
    await vi.waitFor(() => expect(owner.send).toHaveBeenCalledOnce());
    await vi.waitFor(() => expect(isQuarantined(container.db, guildId, actorId)).toBe(true));
    const bans = world.banById.mock.calls.length;
    expect(await banById()).toBe(quarantinedStaffText);
    expect(await run('warn', { user: makeUser(newMember()), reason: 'x' })).toBe(
      quarantinedStaffText,
    );
    expect(world.banById).toHaveBeenCalledTimes(bans);
    expect(await run('case', { id: 1 })).toContain('**Case #1');
    endQuarantine(container.db, guildId, actorId);
    expect(await run('kick', { user: makeUser(newMember()) })).toContain('Kicked');
  });

  describe('do not count', () => {
    it('warnings and timeout escalations', async () => {
      setEscalationRule(
        container.db,
        guildId,
        { warnings: 1, action: 'timeout', durationMs: 60_000 },
        1,
      );
      for (let i = 0; i < 4; i++) {
        await run('warn', { user: makeUser(newMember()), reason: 'x', notify: false });
      }
      await noResponse();
    });

    it('timeouts, unbans and changes to the end of a ban', async () => {
      for (let i = 0; i < 4; i++) {
        await run('timeout', { user: makeUser(newMember()), duration: '1h' });
        await run('unban', { 'user-id': `1000000000000030${i}0` });
      }
      // Already banned: only the expiry changes, and no ban is sent.
      world.fetchBan.mockResolvedValue({ reason: null });
      for (let i = 0; i < 4; i++)
        await run('ban', { 'user-id': `1000000000000040${i}0`, duration: '1d' });
      expect(world.banById).not.toHaveBeenCalled();
      await noResponse();
    });

    it('anything while anti-nuke is off', async () => {
      setAntinukeSettings(
        container.db,
        guildId,
        { enabled: false, threshold: 3, windowSeconds: 60, mode: 'quarantine' },
        2,
      );
      for (let i = 0; i < 4; i++) await banById();
      await noResponse();
    });
  });
});
