import { setImmediate as nextTurn } from 'node:timers/promises';
import { container } from '@sapphire/framework';
import {
  DiscordAPIError,
  Events,
  PermissionFlagsBits,
  PermissionsBitField,
  REST,
  RESTJSONErrorCodes,
  Routes,
} from 'discord.js';
import { eq } from 'drizzle-orm';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import { closeDatabase } from '../src/db/index.js';
import { pendingScreenings, wallets } from '../src/db/schema.js';
import { nukeTracker, setAntinukeSettings } from '../src/features/antinuke/index.js';
import {
  dayMs,
  gateJoin,
  gateLimits,
  resetGateKicks,
  setGateAge,
} from '../src/features/gate/index.js';
import type { ModEvent } from '../src/features/logs/events.js';
import { logMod } from '../src/features/logs/send.js';
import {
  caseByInteraction,
  finishCase,
  listCases,
  reserveCase,
} from '../src/features/moderation/cases.js';
import { resetJoinLog } from '../src/features/moderation/join-log.js';
import { lockMember, unlockMember } from '../src/features/moderation/member-locks.js';
import { recoverPendingCases } from '../src/features/moderation/recovery.js';
import { moderationRequest } from '../src/features/moderation/rest.js';
import { addAlwaysRole, enforceAlwaysRoles } from '../src/features/roles/index.js';
import { assignAutoRoles } from '../src/features/settings/assign.js';
import { screeningJob } from '../src/features/settings/screening.js';
import { rememberScreening } from '../src/features/settings/screening-store.js';
import { addAutoRole, setJoinLogs, setLogChannel } from '../src/features/settings/store.js';
import { testDatabase } from './support/db.js';
import { testEnv } from './support/env.js';

vi.mock('../src/features/logs/send.js', () => ({
  logMod: vi.fn(async () => undefined),
  logConfig: vi.fn(async () => undefined),
  logEconomy: vi.fn(async () => undefined),
  sendLog: vi.fn(async () => true),
}));

const guildId = '100000000000000001';
const botId = '100000000000000004';
const now = 1_800_000_000_000;
let seq = 0;
const members = new Map<string, unknown>();

const guild = {
  id: guildId,
  name: 'Test Server',
  ownerId: '1',
  members: {
    cache: members,
    fetch: vi.fn(async ({ user }: { user: string }) => {
      const member = members.get(user);
      if (member) return member;
      throw Object.assign(new Error('Unknown Member'), { code: RESTJSONErrorCodes.UnknownMember });
    }),
    me: {
      id: botId,
      permissions: new PermissionsBitField(PermissionFlagsBits.KickMembers),
      roles: { highest: { position: 8 } },
    },
  },
  roles: {
    cache: new Map([
      [
        '10',
        {
          id: '10',
          guild: { id: guildId },
          position: 2,
          managed: false,
          permissions: { bitfield: 0n },
        },
      ],
      [
        '11',
        {
          id: '11',
          guild: { id: guildId },
          position: 3,
          managed: false,
          permissions: { bitfield: 0n },
        },
      ],
    ]),
  },
};

/** A member who just joined, with an account `ageDays` old. */
function joined(ageDays: number, options: { bot?: boolean; kickable?: boolean; id?: string } = {}) {
  const id = options.id ?? `2000000000000000${String(seq++).padStart(2, '0')}`;
  const member = {
    id,
    guild,
    pending: false,
    joinedTimestamp: now - 1000,
    kickable: options.kickable ?? true,
    user: { id, bot: options.bot ?? false, createdTimestamp: now - ageDays * dayMs },
    roles: {
      highest: { position: 1 },
      cache: new Map(),
      add: vi.fn(async (_roleId: string, _reason: string) => ({})),
    },
    communicationDisabledUntilTimestamp: null,
    kick: vi.fn(async (_reason: string) => ({})),
    send: vi.fn(async (_message: unknown) => ({})),
  };
  guild.members.cache.set(id, member);
  return member;
}

const modEvents = () => vi.mocked(logMod).mock.calls.map(([, event]) => event as ModEvent);
const join = (member: ReturnType<typeof joined>) => gateJoin(member as never, { now });

const pendingJoin = (userId: string) =>
  container.db.select().from(pendingScreenings).where(eq(pendingScreenings.userId, userId)).get();

const recoverScreenings = () =>
  screeningJob.run({ guilds: { cache: new Map([[guildId, guild]]) } } as never, now);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.setSystemTime(now);
  container.db = testDatabase();
  container.logger = { warn: vi.fn(), error: vi.fn(), info: vi.fn() } as never;
  container.moderationMemberLocks = undefined;
  vi.mocked(logMod).mockClear();
  resetGateKicks();
  guild.members.cache.clear();
  guild.members.fetch.mockClear();
  guild.members.me.permissions = new PermissionsBitField(PermissionFlagsBits.KickMembers);
  setGateAge(container.db, guildId, 7, 'kick', 1);
});

afterEach(() => {
  resetGateKicks();
  closeDatabase(container.db);
  vi.useRealTimers();
});

describe('the join gate age kick', () => {
  it('DMs, then kicks a young account as an automatic case with its own card', async () => {
    const m = joined(2);
    expect(await join(m)).toBe('kicked');
    expect(m.send.mock.invocationCallOrder[0]).toBeLessThan(
      m.kick.mock.invocationCallOrder[0] ?? 0,
    );
    const dm = JSON.stringify(m.send.mock.calls[0]);
    expect(dm).toContain('You are being kicked from **Test Server**');
    expect(dm).toContain('newer than 7 days');
    expect(dm).toContain(`<t:${Math.floor((now + 5 * dayMs) / 1000)}:f>`);
    expect(m.kick).toHaveBeenCalledWith(expect.stringContaining('Tincazz case #1'));
    const entry = caseByInteraction(container.db, guildId, `gate:${m.id}:${now - 1000}`);
    expect(entry).toMatchObject({ action: 'kick', actorId: botId, status: 'applied' });
    expect(modEvents()).toEqual([
      expect.objectContaining({
        type: 'case',
        automatic: true,
        detail: { kind: 'join-gate', minAgeDays: 7, accountCreatedAt: now - 2 * dayMs },
      }),
    ]);
    expect(modEvents()[0]).not.toHaveProperty('outcome');
  });

  it('durably holds the same join when the reserved case enters its DM', async () => {
    const young = joined(1);
    let interrupted: { gatePending: boolean | undefined; status: string | undefined } | undefined;
    young.send.mockImplementationOnce(async () => {
      interrupted = {
        gatePending: pendingJoin(young.id)?.gatePending,
        status: caseByInteraction(
          container.db,
          guildId,
          `gate:${young.id}:${young.joinedTimestamp}`,
        )?.status,
      };
      return {};
    });
    expect(await join(young)).toBe('kicked');
    expect(interrupted).toEqual({ gatePending: true, status: 'pending' });
    expect(pendingJoin(young.id)).toBeUndefined();
  });

  it.each([
    ['an old enough account', () => joined(7)],
    ['a bot', () => joined(1, { bot: true })],
  ])('leaves %s alone', async (_name, make) => {
    const m = make();
    expect(await join(m)).toBeUndefined();
    expect(m.kick).not.toHaveBeenCalled();
  });

  it('does nothing while the age check is off or only blocks the button', async () => {
    setGateAge(container.db, guildId, 7, 'block', 1);
    expect(await join(joined(1))).toBeUndefined();
    setGateAge(container.db, guildId, 0, 'kick', 1);
    expect(await join(joined(1))).toBeUndefined();
    expect(listCases(container.db, guildId, '0')).toEqual([]);
  });

  it('returns a saved kick before checking the new settings or contacting Discord', async () => {
    const m = joined(1);
    expect(await join(m)).toBe('kicked');
    setGateAge(container.db, guildId, 0, 'kick', 2);
    guild.members.cache.delete(m.id);
    guild.members.fetch.mockClear();
    expect(await join(m)).toBe('kicked');
    expect(guild.members.fetch).not.toHaveBeenCalled();
    expect(m.send).toHaveBeenCalledOnce();
    expect(modEvents()).toHaveLength(1);
    expect(pendingJoin(m.id)).toBeUndefined();
    expect(m.kick).toHaveBeenCalledOnce();
  });

  it.each(['pending', 'unknown', 'failed'] as const)(
    'returns a %s replay without another action',
    async (status) => {
      const m = joined(1);
      const { entry } = reserveCase(container.db, {
        guildId,
        actorId: botId,
        interactionId: `gate:${m.id}:${m.joinedTimestamp}`,
        targetId: m.id,
        action: 'kick',
        reason: 'Join gate',
        createdAt: now,
      });
      if (status !== 'pending') finishCase(container.db, guildId, entry.id, status);
      setGateAge(container.db, guildId, 0, 'kick', 2);
      expect(await join(m)).toBe(status === 'failed' ? 'failed' : 'unconfirmed');
      expect(guild.members.fetch).not.toHaveBeenCalled();
      expect(m.send).not.toHaveBeenCalled();
      expect(m.kick).not.toHaveBeenCalled();
      expect(modEvents()).toEqual([]);
    },
  );

  it('records a refused kick and puts it on the card', async () => {
    const m = joined(1);
    m.kick.mockRejectedValue(
      new DiscordAPIError(
        { code: RESTJSONErrorCodes.MissingPermissions, message: 'Missing Permissions' },
        RESTJSONErrorCodes.MissingPermissions,
        403,
        'DELETE',
        '/x',
        {},
      ),
    );
    expect(await join(m)).toBe('failed');
    expect(modEvents()).toEqual([
      expect.objectContaining({ outcome: { kind: 'refused', why: 'denied' } }),
    ]);
  });

  it('leaves accounts it may not kick, or that staff are handling, and summarises them', async () => {
    guild.members.me.permissions = new PermissionsBitField(0n);
    expect(await join(joined(1))).toBe('not-kicked');
    guild.members.me.permissions = new PermissionsBitField(PermissionFlagsBits.KickMembers);
    expect(await join(joined(1, { kickable: false }))).toBe('not-kicked');
    const busy = joined(1);
    lockMember(guildId, busy.id);
    expect(await join(busy)).toBe('not-kicked');
    unlockMember(guildId, busy.id);
    expect(listCases(container.db, guildId, busy.id)).toEqual([]);
    expect(modEvents()).toEqual([]);
    await vi.advanceTimersByTimeAsync(gateLimits.windowMs);
    expect(modEvents()).toEqual([
      expect.objectContaining({ type: 'gate_kicks', kicked: 0, notKicked: 3, failed: 0 }),
    ]);
  });

  it('checks the gate again before each queued kick', async () => {
    let release = () => {};
    const first = joined(1);
    first.kick.mockReturnValue(new Promise((resolve) => (release = () => resolve({}))));
    const second = joined(1);
    const results = Promise.all([join(first), join(second)]);
    await vi.waitFor(() => expect(first.kick).toHaveBeenCalled());
    // Staff turn the check off while the first kick is still running.
    setGateAge(container.db, guildId, 0, 'kick', 2);
    release();
    expect(await results).toEqual(['kicked', 'not-kicked']);
    expect(second.kick).not.toHaveBeenCalled();
    expect(second.send).not.toHaveBeenCalled();
  });

  it('does not reserve a queued kick for a membership that was replaced', async () => {
    let release!: () => void;
    const first = joined(1);
    first.kick.mockReturnValue(
      new Promise((resolve) => {
        release = () => resolve({});
      }),
    );
    const old = joined(1);
    const results = Promise.all([join(first), join(old)]);
    await vi.waitFor(() => expect(first.kick).toHaveBeenCalled());
    const replacement = joined(1, { id: old.id });
    replacement.joinedTimestamp += 100;
    release();
    expect(await results).toEqual(['kicked', 'stale']);
    expect(listCases(container.db, guildId, old.id)).toEqual([]);
    expect(old.send).not.toHaveBeenCalled();
    expect(replacement.kick).not.toHaveBeenCalled();
  });

  it.each(['left', 'rejoined', 'unavailable'] as const)(
    'does not kick when the target %s while the DM is in flight',
    async (change) => {
      const old = joined(1);
      old.send.mockImplementationOnce(async () => {
        if (change === 'left') guild.members.cache.delete(old.id);
        else if (change === 'rejoined') joined(1, { id: old.id }).joinedTimestamp += 100;
        else guild.members.fetch.mockRejectedValueOnce(new Error('REST unavailable'));
        return {};
      });
      expect(await join(old)).toBe(change === 'unavailable' ? 'unconfirmed' : 'stale');
      expect(old.kick).not.toHaveBeenCalled();
      expect(listCases(container.db, guildId, old.id)).toMatchObject([{ status: 'failed' }]);
      expect(pendingJoin(old.id)?.gatePending).toBe(change === 'unavailable' ? true : undefined);
      expect(modEvents()).toEqual([
        expect.objectContaining({ outcome: { kind: 'skipped', reason: expect.any(String) } }),
      ]);
    },
  );

  it('refuses the kick when the membership changes at REST dispatch', async () => {
    const old = joined(1);
    const transport = vi.fn(async () => new Response(null, { status: 204 }));
    const rest = new REST({ makeRequest: moderationRequest(transport) }).setToken('test');
    old.kick.mockImplementationOnce(async (reason) => {
      joined(1, { id: old.id }).joinedTimestamp += 100;
      await rest.delete(Routes.guildMember(guildId, old.id), { reason });
      return {};
    });
    expect(await join(old)).toBe('stale');
    expect(transport).not.toHaveBeenCalled();
    expect(listCases(container.db, guildId, old.id)).toMatchObject([{ status: 'failed' }]);
    expect(pendingJoin(old.id)).toBeUndefined();
  });

  it('checks the age again with the current time before each queued kick', async () => {
    let release = () => {};
    const first = joined(1);
    first.kick.mockReturnValue(new Promise((resolve) => (release = () => resolve({}))));
    // A second short of old enough when it joined.
    const second = { ...joined(0), user: { ...joined(0).user } };
    second.user.createdTimestamp = now - 7 * dayMs + 1000;
    second.user.id = second.id;
    guild.members.cache.set(second.id, second);
    const results = Promise.all([join(first), join(second as never)]);
    await vi.waitFor(() => expect(first.kick).toHaveBeenCalled());
    // The first kick takes a while: the second account comes of age while it waits.
    vi.setSystemTime(now + 2000);
    release();
    expect(await results).toEqual(['kicked', 'not-kicked']);
    expect(second.kick).not.toHaveBeenCalled();
    expect(second.send).not.toHaveBeenCalled();
  });

  it('skips a join without a join time, which has no safe case ID', async () => {
    const m = { ...joined(1), joinedTimestamp: null };
    expect(await join(m as never)).toBe('not-kicked');
    expect(m.kick).not.toHaveBeenCalled();
    expect(m.send).not.toHaveBeenCalled();
    expect(listCases(container.db, guildId, m.id)).toEqual([]);
  });

  it('counts a kick that ends after its window closed in the next summary', async () => {
    const cards = gateLimits.cardsPerWindow;
    gateLimits.cardsPerWindow = 0;
    try {
      let release = () => {};
      const m = joined(1);
      m.kick.mockReturnValue(new Promise((resolve) => (release = () => resolve({}))));
      const result = join(m);
      await vi.waitFor(() => expect(m.kick).toHaveBeenCalled());
      await vi.advanceTimersByTimeAsync(gateLimits.windowMs);
      release();
      expect(await result).toBe('kicked');
      await vi.advanceTimersByTimeAsync(gateLimits.windowMs);
      expect(modEvents()).toEqual([
        expect.objectContaining({ type: 'gate_kicks', kicked: 1, userIds: [m.id] }),
      ]);
    } finally {
      gateLimits.cardsPerWindow = cards;
    }
  });

  it('summarises a raid after the first few cards and DMs only the first few', async () => {
    const dms = gateLimits.dmsPerWindow;
    gateLimits.dmsPerWindow = 2;
    try {
      const raid = Array.from({ length: 6 }, () => joined(1));
      // All at once: they are kicked one at a time.
      expect(await Promise.all(raid.map(join))).toEqual(Array(6).fill('kicked'));
      for (const m of raid) expect(m.kick).toHaveBeenCalledOnce();
      expect(raid.filter((m) => m.send.mock.calls.length > 0)).toHaveLength(2);
      const cards = () => modEvents().filter(({ type }) => type === 'case');
      expect(cards()).toHaveLength(gateLimits.cardsPerWindow);
      expect(modEvents().some(({ type }) => type === 'gate_kicks')).toBe(false);
      await vi.advanceTimersByTimeAsync(gateLimits.windowMs);
      expect(modEvents().at(-1)).toEqual({
        type: 'gate_kicks',
        kicked: 3,
        userIds: raid.slice(3).map(({ id }) => id),
        failed: 0,
        notKicked: 0,
        minAgeDays: 7,
      });
      // A new window starts over with cards.
      await join(joined(1));
      expect(cards()).toHaveLength(gateLimits.cardsPerWindow + 1);
    } finally {
      gateLimits.dmsPerWindow = dms;
    }
  });

  it('never counts its kicks for anti-nuke, which are automatic', async () => {
    setAntinukeSettings(
      container.db,
      guildId,
      { enabled: true, threshold: 2, windowSeconds: 60, mode: 'quarantine' },
      1,
    );
    container.antinukeTracker = undefined;
    const raid = Array.from({ length: 4 }, () => joined(1));
    expect(await Promise.all(raid.map(join))).toEqual(Array(4).fill('kicked'));
    expect(nukeTracker().size).toBe(0);
    expect(modEvents().some(({ type }) => type === 'antinuke')).toBe(false);
  });
});

describe('the join listener', () => {
  let client: ReturnType<typeof createClient>;

  beforeAll(async () => {
    client = createClient(testEnv);
    await client.stores.load();
  });

  function setJoinRoles() {
    guild.members.me.permissions = new PermissionsBitField(
      PermissionFlagsBits.KickMembers | PermissionFlagsBits.ManageRoles,
    );
    addAutoRole(container.db, guildId, '10', 'member', 1);
    addAlwaysRole(container.db, guildId, '11', 1);
  }

  it('recovers a screened join after a restart during its reserved kick, without kicking again', async () => {
    setJoinRoles();
    const young = joined(1);
    const interactionId = `gate:${young.id}:${young.joinedTimestamp}`;
    rememberScreening(young as never, true);
    const { entry } = reserveCase(container.db, {
      guildId,
      actorId: botId,
      interactionId,
      targetId: young.id,
      action: 'kick',
      reason: 'Join gate',
      createdAt: now,
    });
    recoverPendingCases(container.db);
    // The scheduler's read succeeds, but its post-case observation can't confirm the join yet.
    guild.members.fetch
      .mockResolvedValueOnce(young)
      .mockRejectedValueOnce(new Error('Member API unavailable'));
    await recoverScreenings();
    expect(young.roles.add).not.toHaveBeenCalled();
    expect(pendingJoin(young.id)?.gatePending).toBe(true);

    await recoverScreenings();
    expect(young.roles.add.mock.calls).toEqual([
      ['10', 'auto-role'],
      ['11', 'always-role'],
    ]);
    expect(young.send).not.toHaveBeenCalled();
    expect(young.kick).not.toHaveBeenCalled();
    expect(listCases(container.db, guildId, young.id)).toMatchObject([
      { id: entry.id, status: 'unknown' },
    ]);
    expect(pendingJoin(young.id)).toBeUndefined();
  });

  it('does not repeat auto-roles if a member update arrives during a released gate join', async () => {
    setJoinRoles();
    const young = joined(1, { kickable: false });
    young.roles.add.mockImplementationOnce(async () => {
      client.emit(Events.GuildMemberUpdate, young as never, young as never);
      return {};
    });
    client.emit(Events.GuildMemberAdd, young as never);
    await nextTurn();
    expect(young.roles.add.mock.calls.filter(([roleId]) => roleId === '10')).toEqual([
      ['10', 'auto-role'],
    ]);
  });

  it('defers both role paths through a transient preflight and the held hourly retry', async () => {
    setJoinRoles();
    const young = joined(1);
    young.pending = true;
    guild.members.fetch.mockRejectedValueOnce(new Error('Member API unavailable'));
    client.emit(Events.GuildMemberAdd, young as never);
    await new Promise((resolve) => setImmediate(resolve));
    expect(pendingJoin(young.id)).toMatchObject({
      joinedAt: young.joinedTimestamp,
      gatePending: true,
    });
    expect(listCases(container.db, guildId, young.id)).toEqual([]);
    expect(young.send).not.toHaveBeenCalled();

    resetGateKicks(); // The durable flag also works with an empty queue after a restart.
    const before = { ...young };
    young.pending = false;
    client.emit(Events.GuildMemberUpdate, before as never, young as never);
    await new Promise((resolve) => setImmediate(resolve));
    expect(young.roles.add).not.toHaveBeenCalled();
    expect(await assignAutoRoles(young as never)).toBe(false);
    await enforceAlwaysRoles(young as never);
    expect(young.roles.add).not.toHaveBeenCalled();

    let release!: () => void;
    let started!: () => void;
    const inRetry = new Promise<void>((resolve) => (started = resolve));
    guild.members.fetch.mockResolvedValueOnce(young).mockImplementationOnce(async () => {
      started();
      await new Promise<void>((resolve) => (release = resolve));
      return young;
    });
    const recovery = recoverScreenings();
    await inRetry;
    await enforceAlwaysRoles(young as never);
    expect(young.roles.add).not.toHaveBeenCalled();
    release();
    await recovery;
    expect(young.kick).toHaveBeenCalledOnce();
    expect(young.roles.add).not.toHaveBeenCalled();
    expect(pendingJoin(young.id)).toBeUndefined();
  });

  it('keeps the marker across another failed read and retries before screening completes', async () => {
    setJoinRoles();
    const young = joined(1);
    young.pending = true;
    guild.members.fetch.mockRejectedValueOnce(new Error('Member API unavailable'));
    expect(await join(young)).toBe('retry-check');
    guild.members.fetch
      .mockResolvedValueOnce(young)
      .mockRejectedValueOnce(new Error('Member API still unavailable'));
    await recoverScreenings();
    expect(pendingJoin(young.id)).toMatchObject({ gatePending: true });
    expect(young.kick).not.toHaveBeenCalled();
    await recoverScreenings();
    expect(young.kick).toHaveBeenCalledOnce();
    expect(young.roles.add).not.toHaveBeenCalled();
    expect(pendingJoin(young.id)).toBeUndefined();
  });

  it.each([true, false])('resumes an allowed join (still in screening: %s)', async (pending) => {
    setJoinRoles();
    const young = joined(1);
    young.pending = pending;
    container.db
      .insert(wallets)
      .values({ guildId, userId: young.id, balance: 10, createdAt: 0, departedAt: 1 })
      .run();
    guild.members.fetch.mockRejectedValueOnce(new Error('Member API unavailable'));
    expect(await join(young)).toBe('retry-check');
    if (pending) setGateAge(container.db, guildId, 1, 'kick', now);
    else young.kickable = false;
    await recoverScreenings();
    expect(young.kick).not.toHaveBeenCalled();
    expect(container.db.select().from(wallets).get()?.departedAt).toBeNull();
    if (pending) {
      expect(young.roles.add).not.toHaveBeenCalled();
      expect(pendingJoin(young.id)).toMatchObject({ gatePending: false });
    } else {
      expect(young.roles.add.mock.calls).toEqual([
        ['10', 'auto-role'],
        ['11', 'always-role'],
      ]);
      expect(pendingJoin(young.id)).toBeUndefined();
    }
  });

  it('does not recreate a retry marker when a member leaves during the preflight', async () => {
    const young = joined(1);
    guild.members.fetch.mockRejectedValueOnce(new Error('Member API unavailable'));
    expect(await join(young)).toBe('retry-check');
    guild.members.fetch.mockResolvedValueOnce(young).mockImplementationOnce(async () => {
      guild.members.cache.delete(young.id);
      client.emit(Events.GuildMemberRemove, young as never);
      throw new Error('Member API unavailable again');
    });
    await recoverScreenings();
    expect(young.kick).not.toHaveBeenCalled();
    expect(pendingJoin(young.id)).toBeUndefined();
  });

  it('does not kick the replacement join or delete its marker when retrying a stale row', async () => {
    const old = joined(1);
    guild.members.fetch.mockRejectedValueOnce(new Error('Member API unavailable'));
    expect(await join(old)).toBe('retry-check');
    const replacement = joined(1, { id: old.id });
    replacement.joinedTimestamp += 100;
    guild.members.fetch.mockImplementationOnce(async () => {
      guild.members.fetch.mockRejectedValueOnce(new Error('Member API unavailable'));
      expect(await join(replacement)).toBe('retry-check');
      return old;
    });
    await recoverScreenings();
    expect(old.kick).not.toHaveBeenCalled();
    expect(replacement.kick).not.toHaveBeenCalled();
    expect(pendingJoin(old.id)).toMatchObject({
      joinedAt: replacement.joinedTimestamp,
      gatePending: true,
    });
  });

  it.each(['write', 'post-DM read'] as const)(
    'never reruns a case whose %s was unconfirmed during recovery',
    async (step) => {
      setJoinRoles();
      const young = joined(1);
      guild.members.fetch.mockRejectedValueOnce(new Error('Member API unavailable'));
      expect(await join(young)).toBe('retry-check');
      if (step === 'post-DM read') {
        young.send.mockImplementationOnce(async () => {
          guild.members.fetch.mockRejectedValueOnce(new Error('Member API unavailable'));
          return {};
        });
      } else {
        young.kick.mockRejectedValueOnce(new Error('Discord did not confirm the kick'));
      }
      await recoverScreenings();
      expect(young.roles.add).not.toHaveBeenCalled();
      expect(pendingJoin(young.id)).toMatchObject({ gatePending: true });
      await recoverScreenings();
      expect(young.roles.add).toHaveBeenCalledWith('10', 'auto-role');
      expect(young.send).toHaveBeenCalledOnce();
      expect(young.kick).toHaveBeenCalledTimes(step === 'write' ? 1 : 0);
      expect(listCases(container.db, guildId, young.id)).toMatchObject([
        { status: step === 'write' ? 'unknown' : 'failed' },
      ]);
      expect(pendingJoin(young.id)).toBeUndefined();
    },
  );

  it('gives a kicked account no auto-role and no join card, and an old one both', async () => {
    // Real timers for the listener, with the clock still at `now`.
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(now);
    client.user = { id: botId } as never;
    guild.members.me.permissions = new PermissionsBitField(
      PermissionFlagsBits.KickMembers | PermissionFlagsBits.ManageRoles,
    );
    addAutoRole(container.db, guildId, '10', 'member', 1);
    // The listener has its own copy of the log sender, so its cards reach this channel.
    const send = vi.fn(async (_body: unknown) => ({}));
    client.channels.cache.set('50', { id: '50', isSendable: () => true, send } as never);
    setLogChannel(container.db, guildId, 'mod', '50', 1);
    setJoinLogs(container.db, guildId, true, 1);
    const young = joined(1);
    client.emit(Events.GuildMemberAdd, young as never);
    await vi.waitFor(() => expect(young.kick).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(young.roles.add).not.toHaveBeenCalled();
    const old = joined(30);
    client.emit(Events.GuildMemberAdd, old as never);
    await vi.waitFor(() => expect(old.roles.add).toHaveBeenCalledWith('10', 'auto-role'));
    expect(old.kick).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    expect(JSON.stringify(send.mock.calls[0])).toContain('Case #1');
    expect(JSON.stringify(send.mock.calls[0])).not.toContain('Member joined');
    expect(JSON.stringify(send.mock.calls[1])).toContain('Member joined');
    resetJoinLog();
  });

  it.each([true, false])(
    'defers role grants while a young screened member is waiting (kick: %s)',
    async (kick) => {
      vi.useRealTimers();
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(now);
      client.user = { id: botId } as never;
      guild.members.me.permissions = new PermissionsBitField(
        PermissionFlagsBits.KickMembers | PermissionFlagsBits.ManageRoles,
      );
      addAutoRole(container.db, guildId, '10', 'member', 1);
      addAlwaysRole(container.db, guildId, '11', 1);
      const young = joined(1);
      young.pending = true;
      let release!: () => void;
      young.send.mockReturnValue(
        new Promise((resolve) => {
          release = () => resolve({});
        }),
      );
      client.emit(Events.GuildMemberAdd, young as never);
      await vi.waitFor(() => expect(young.send).toHaveBeenCalled());
      const before = { ...young, partial: false };
      young.pending = false;
      client.emit(Events.GuildMemberUpdate, before as never, young as never);
      await new Promise((resolve) => setImmediate(resolve));
      expect(young.roles.add).not.toHaveBeenCalled();
      if (!kick) young.kickable = false;
      release();
      if (kick) {
        await vi.waitFor(() => expect(young.kick).toHaveBeenCalledOnce());
        await new Promise((resolve) => setImmediate(resolve));
        expect(young.roles.add).not.toHaveBeenCalled();
        // Discord may update the member again before delivering their removal.
        client.emit(Events.GuildMemberUpdate, before as never, young as never);
        await new Promise((resolve) => setImmediate(resolve));
        expect(young.roles.add).not.toHaveBeenCalled();
      } else {
        await vi.waitFor(() => expect(young.roles.add).toHaveBeenCalledTimes(2));
        expect(young.roles.add).toHaveBeenCalledWith('10', 'auto-role');
        expect(young.roles.add).toHaveBeenCalledWith('11', 'always-role');
        expect(young.kick).not.toHaveBeenCalled();
      }
    },
  );

  it('keeps the join held after an unconfirmed kick until the hourly job observes it', async () => {
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(now);
    client.user = { id: botId } as never;
    addAutoRole(container.db, guildId, '10', 'member', 1);
    const young = { ...joined(1), pending: true };
    guild.members.cache.set(young.id, young);
    // A 5xx: Discord may or may not have kicked them.
    young.kick.mockRejectedValue(
      new DiscordAPIError({ code: 0, message: 'Server Error' }, 0, 500, 'DELETE', '/x', {}),
    );
    client.emit(Events.GuildMemberAdd, young as never);
    await vi.waitFor(() =>
      expect(
        caseByInteraction(container.db, guildId, `gate:${young.id}:${now - 1000}`),
      ).toMatchObject({ status: 'unknown' }),
    );
    await vi.waitFor(() =>
      expect(pendingJoin(young.id)).toMatchObject({
        guildId,
        joinedAt: young.joinedTimestamp,
        gatePending: true,
      }),
    );
    expect(young.roles.add).not.toHaveBeenCalled();
    young.pending = false;
    guild.members.me.permissions.add(PermissionFlagsBits.ManageRoles);
    await recoverScreenings();
    expect(young.roles.add).toHaveBeenCalledWith('10', 'auto-role');
    expect(young.kick).toHaveBeenCalledOnce();
  });
});
