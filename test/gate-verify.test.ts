import { container } from '@sapphire/framework';
import { Collection, OverwriteType, PermissionFlagsBits, PermissionsBitField } from 'discord.js';
import * as fc from 'fast-check';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import { openDatabase } from '../src/db/index.js';
import {
  dayMs,
  encodeGateVerifyId,
  gateOverwriteProblem,
  gateReplies,
  gateRoleForbiddenPermissions,
  isGateVerifyId,
  isTooYoung,
  oldEnoughAt,
  setGateAge,
  setJoinGate,
  verifyMember,
} from '../src/features/gate/index.js';
import {
  dangerousPermissions,
  memberRoleForbiddenPermissions,
} from '../src/features/settings/config.js';
import { testEnv } from './support/env.js';

const guildId = '2';
const now = 1_800_000_000_000;
const role = (id: string, permissions = 0n, position = 2) => ({
  id,
  guild: { id: guildId },
  position,
  managed: false,
  permissions: { bitfield: permissions },
});

const overwriteChannel = (id: string, roleId: string, allow: bigint) => ({
  id,
  permissionOverwrites: {
    cache: new Collection([
      [roleId, { id: roleId, type: OverwriteType.Role, allow: new PermissionsBitField(allow) }],
    ]),
  },
});

let guild: {
  id: string;
  roles: { cache: Collection<string, ReturnType<typeof role>>; fetch: ReturnType<typeof vi.fn> };
  channels: {
    cache: Collection<string, ReturnType<typeof overwriteChannel>>;
    fetch: ReturnType<typeof vi.fn>;
  };
  members: { fetch: ReturnType<typeof vi.fn>; fetchMe: ReturnType<typeof vi.fn> };
};

function member(options: { pending?: boolean; held?: string[]; createdAt?: number } = {}) {
  return {
    pending: options.pending ?? false,
    user: { id: '5', createdTimestamp: options.createdAt ?? now - 365 * dayMs },
    roles: {
      cache: new Map((options.held ?? []).map((id) => [id, {}])),
      add: vi.fn(async (_id: string, _reason: string) => ({})),
    },
  };
}

const press = { userId: '5', channelId: '70', messageId: 'm' };
const verify = (m: ReturnType<typeof member>, panel = press) => {
  guild.members.fetch.mockResolvedValueOnce(m);
  return verifyMember(container.db, guild as never, panel, now);
};

beforeEach(() => {
  container.db = openDatabase(':memory:');
  container.logger = { warn: vi.fn(), error: vi.fn(), info: vi.fn() } as never;
  guild = {
    id: guildId,
    roles: {
      cache: new Collection([
        [guildId, role(guildId, 0n, 0)],
        ['10', role('10')],
        ['80', role('80', PermissionFlagsBits.ManageRoles, 8)],
      ]),
      fetch: vi.fn(async () => guild.roles.cache),
    },
    channels: { cache: new Collection(), fetch: vi.fn(async () => guild.channels.cache) },
    members: {
      fetch: vi.fn(),
      fetchMe: vi.fn(async () => ({
        roles: {
          cache: new Collection([
            [guildId, {}],
            ['80', {}],
          ]),
        },
      })),
    },
  };
  setJoinGate(container.db, guildId, { channelId: '70', roleId: '10', messageId: 'm' }, 1);
});

describe('the Verify button', () => {
  it('gives the role once, quietly', async () => {
    const m = member();
    expect(await verify(m)).toBe(gateReplies.verified);
    expect(m.roles.add).toHaveBeenCalledExactlyOnceWith('10', 'Join gate verification');
    expect(await verify(member({ held: ['10'] }))).toBe(gateReplies.already);
  });

  it('waits for membership screening', async () => {
    const m = member({ pending: true });
    expect(await verify(m)).toBe(gateReplies.screening);
    expect(m.roles.add).not.toHaveBeenCalled();
  });

  it('says when the gate is off or its role is gone', async () => {
    guild.roles.cache.delete('10');
    expect(await verify(member())).toBe(gateReplies.roleGone);
    container.db = openDatabase(':memory:');
    expect(await verify(member())).toBe(gateReplies.off);
  });

  it.each([
    [
      'without Manage Roles',
      () => {
        guild.roles.cache.set('80', role('80', 0n, 8));
      },
      'Manage Roles',
    ],
    [
      'when the role is above the bot',
      () => {
        guild.roles.cache.set('10', role('10', 0n, 9));
      },
      'at or above my highest role',
    ],
    [
      'when the role gained moderator permissions',
      () => {
        guild.roles.cache.set('10', role('10', PermissionFlagsBits.KickMembers));
      },
      'moderator permissions',
    ],
    [
      'when the role can manage nicknames, threads or see the audit log',
      () => {
        guild.roles.cache.set(
          '10',
          role('10', PermissionFlagsBits.ManageNicknames | PermissionFlagsBits.ViewAuditLog),
        );
      },
      'moderator permissions',
    ],
    [
      'when a channel overwrite gives the role a moderator permission',
      () => {
        guild.channels.cache.set(
          '71',
          overwriteChannel('71', '10', PermissionFlagsBits.ManageThreads),
        );
      },
      '<#71>',
    ],
  ])('refuses %s and points at staff', async (_name, setUp, why) => {
    setUp();
    const m = member();
    const text = await verify(m);
    expect(text).toContain("tell the server's staff");
    expect(text).toContain(why);
    expect(m.roles.add).not.toHaveBeenCalled();
  });

  it('refuses a young account while the gate blocks, until it is old enough', async () => {
    setGateAge(container.db, guildId, 7, 'block', 1);
    const createdAt = now - 6 * dayMs;
    const young = member({ createdAt });
    expect(await verify(young)).toBe(gateReplies.tooYoung(createdAt + 7 * dayMs));
    expect(young.roles.add).not.toHaveBeenCalled();
    expect(await verify(member({ createdAt: now - 7 * dayMs }))).toBe(gateReplies.verified);
  });

  it('refuses a young account under a kick age check too, in case the kick never happened', async () => {
    setGateAge(container.db, guildId, 7, 'kick', 1);
    const createdAt = now - 6 * dayMs;
    const young = member({ createdAt });
    expect(await verify(young)).toBe(gateReplies.tooYoung(createdAt + 7 * dayMs));
    expect(young.roles.add).not.toHaveBeenCalled();
    expect(await verify(member({ createdAt: now - 7 * dayMs }))).toBe(gateReplies.verified);
  });

  it('ignores harmless channel overwrites and other roles', async () => {
    guild.channels.cache.set(
      '71',
      overwriteChannel(
        '71',
        '10',
        PermissionFlagsBits.ViewChannel | PermissionFlagsBits.SendMessages,
      ),
    );
    guild.channels.cache.set(
      '72',
      overwriteChannel('72', '11', PermissionFlagsBits.ManageMessages),
    );
    expect(await verify(member())).toBe(gateReplies.verified);
  });

  it('answers when Discord refuses the role', async () => {
    const m = member();
    m.roles.add.mockRejectedValue(new Error('Missing Permissions'));
    expect(await verify(m)).toBe(gateReplies.failed);
  });

  it.each([
    { channelId: '71', messageId: 'm' },
    { channelId: '70', messageId: 'old' },
  ])('refuses a button from $channelId/$messageId before reading Discord', async (panel) => {
    const m = member();
    expect(await verify(m, { ...press, ...panel })).toBe(gateReplies.oldPanel);
    expect(guild.roles.fetch).not.toHaveBeenCalled();
    expect(m.roles.add).not.toHaveBeenCalled();
  });

  it('checks the current panel and age again after the Discord reads', async () => {
    const m = member({ createdAt: now - 2 * dayMs });
    let release!: () => void;
    const delayed = () =>
      new Promise((resolve) => {
        release = () => resolve(guild.channels.cache);
      });
    guild.channels.fetch.mockImplementationOnce(delayed);
    const ageRace = verify(m);
    setGateAge(container.db, guildId, 7, 'block', 2);
    release();
    expect(await ageRace).toBe(gateReplies.tooYoung(now + 5 * dayMs));

    guild.channels.fetch.mockImplementationOnce(delayed);
    const panelRace = verify(m);
    setJoinGate(container.db, guildId, { channelId: '70', roleId: '10', messageId: 'new' }, 3);
    release();
    expect(await panelRace).toBe(gateReplies.oldPanel);
    expect(m.roles.add).not.toHaveBeenCalled();
  });

  it('refuses fresh unsafe overwrites, deleted roles and stale bot authority', async () => {
    const m = member();
    const overwrite = overwriteChannel('71', '10', PermissionFlagsBits.ManageMessages);
    guild.channels.fetch.mockResolvedValueOnce(new Collection([['71', overwrite]]));
    expect(await verify(m)).toContain('<#71>');

    const freshRoles = guild.roles.cache.clone();
    freshRoles.delete('10');
    guild.roles.fetch.mockResolvedValueOnce(freshRoles);
    expect(await verify(m)).toBe(gateReplies.roleGone);

    const freshWithoutBotRole = guild.roles.cache.clone();
    freshWithoutBotRole.delete('80');
    guild.roles.fetch.mockResolvedValueOnce(freshWithoutBotRole);
    expect(await verify(m)).toContain('Manage Roles');

    guild.channels.fetch.mockRejectedValueOnce(new Error('REST unavailable'));
    expect(await verify(m)).toBe(gateReplies.failed);
    expect(m.roles.add).not.toHaveBeenCalled();
  });
});

describe('the verification role mask', () => {
  it('is stricter than the auto-role mask and covers every moderation bit', () => {
    expect(gateRoleForbiddenPermissions & dangerousPermissions).toBe(dangerousPermissions);
    expect(gateRoleForbiddenPermissions & memberRoleForbiddenPermissions).toBe(
      memberRoleForbiddenPermissions,
    );
    for (const bit of [
      PermissionFlagsBits.ManageNicknames,
      PermissionFlagsBits.ManageThreads,
      PermissionFlagsBits.ManageEvents,
      PermissionFlagsBits.ManageGuildExpressions,
      PermissionFlagsBits.CreateEvents,
      PermissionFlagsBits.CreateGuildExpressions,
      PermissionFlagsBits.MuteMembers,
      PermissionFlagsBits.DeafenMembers,
      PermissionFlagsBits.MoveMembers,
      PermissionFlagsBits.ViewAuditLog,
      PermissionFlagsBits.ViewGuildInsights,
      PermissionFlagsBits.PinMessages,
      PermissionFlagsBits.BypassSlowmode,
    ]) {
      expect(gateRoleForbiddenPermissions & bit).toBe(bit);
    }
    for (const bit of [
      PermissionFlagsBits.ViewChannel,
      PermissionFlagsBits.SendMessages,
      PermissionFlagsBits.ReadMessageHistory,
      PermissionFlagsBits.AddReactions,
      PermissionFlagsBits.Connect,
      PermissionFlagsBits.Speak,
    ]) {
      expect(gateRoleForbiddenPermissions & bit).toBe(0n);
    }
  });
});

describe('the overwrite refusal', () => {
  it('names each permission once, aliases included, and caps the channels it lists', () => {
    const allow = PermissionFlagsBits.ManageGuildExpressions | PermissionFlagsBits.ManageThreads;
    const overwrites = Array.from({ length: 7 }, (_, i) => ({ channelId: `7${i}`, allow }));
    const text = gateOverwriteProblem('10', overwrites) ?? '';
    expect(text.match(/Manage Guild Expressions/g)).toHaveLength(1);
    expect(text).not.toContain('Emojis');
    expect(text).toContain('Manage Threads');
    expect(text).toContain('<#74> and 2 more');
    expect(
      gateOverwriteProblem('10', [{ channelId: '70', allow: PermissionFlagsBits.ViewChannel }]),
    ).toBeUndefined();
  });
});

describe('account age', () => {
  it('is never too young with the check off, and old enough exactly at its age', async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 2_000_000_000_000 }),
        fc.integer({ min: 0, max: 365 }),
        fc.integer({ min: 0, max: 2_000_000_000_000 }),
        (createdAt, days, at) => {
          const young = isTooYoung(createdAt, days, at);
          if (days === 0) return !young;
          return young === at < oldEnoughAt(createdAt, days);
        },
      ),
    );
  });
});

describe('the Verify custom ID', () => {
  it('only matches its own ID and never throws', async () => {
    expect(isGateVerifyId(encodeGateVerifyId())).toBe(true);
    await fc.assert(
      fc.property(fc.string(), (id) => {
        expect(isGateVerifyId(id)).toBe(id === encodeGateVerifyId());
      }),
    );
  });

  it('is a server handler that answers only in a server', async () => {
    const client = createClient(testEnv);
    await client.stores.load();
    const handler = client.stores.get('interaction-handlers').get('gate-verify');
    expect(handler).toBeDefined();
    const parsed = await handler?.parse({
      customId: encodeGateVerifyId(),
      guildId,
      guild: {},
      inGuild: () => true,
    } as never);
    expect(parsed?.isSome()).toBe(true);
    const other = await handler?.parse({
      customId: 'gate:verifyx',
      guildId,
      guild: {},
      inGuild: () => true,
    } as never);
    expect(other?.isNone()).toBe(true);
    await client.destroy();
  });
});
