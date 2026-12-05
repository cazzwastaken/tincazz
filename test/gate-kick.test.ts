import { container } from '@sapphire/framework';
import {
  DiscordAPIError,
  Events,
  PermissionFlagsBits,
  PermissionsBitField,
  RESTJSONErrorCodes,
} from 'discord.js';
import { eq } from 'drizzle-orm';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import { closeDatabase, openDatabase } from '../src/db/index.js';
import { pendingScreenings } from '../src/db/schema.js';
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
import { caseByInteraction, listCases } from '../src/features/moderation/cases.js';
import { lockMember, unlockMember } from '../src/features/moderation/member-locks.js';
import { addAutoRole } from '../src/features/settings/store.js';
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

const guild = {
  id: guildId,
  name: 'Test Server',
  ownerId: '1',
  members: {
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
    ]),
  },
};

/** A member who just joined, with an account `ageDays` old. */
function joined(ageDays: number, options: { bot?: boolean; kickable?: boolean; id?: string } = {}) {
  const id = options.id ?? `2000000000000000${String(seq++).padStart(2, '0')}`;
  return {
    id,
    guild,
    pending: false,
    joinedTimestamp: now - 1000,
    kickable: options.kickable ?? true,
    user: { id, bot: options.bot ?? false, createdTimestamp: now - ageDays * dayMs },
    roles: { highest: { position: 1 }, cache: new Map(), add: vi.fn(async () => ({})) },
    communicationDisabledUntilTimestamp: null,
    kick: vi.fn(async (_reason: string) => ({})),
    send: vi.fn(async (_message: unknown) => ({})),
  };
}

const modEvents = () => vi.mocked(logMod).mock.calls.map(([, event]) => event as ModEvent);
const join = (member: ReturnType<typeof joined>) => gateJoin(member as never, now);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.setSystemTime(now);
  container.db = openDatabase(':memory:');
  container.logger = { warn: vi.fn(), error: vi.fn(), info: vi.fn() } as never;
  container.moderationMemberLocks = undefined;
  vi.mocked(logMod).mockClear();
  resetGateKicks();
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

  it('kicks a join only once, even if Discord repeats the event', async () => {
    const m = joined(1);
    expect(await join(m)).toBe('kicked');
    expect(await join(m)).toBe('not-kicked');
    expect(m.kick).toHaveBeenCalledOnce();
  });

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
    expect(await results).toEqual(['kicked', undefined]);
    expect(second.kick).not.toHaveBeenCalled();
    expect(second.send).not.toHaveBeenCalled();
  });

  it('checks the age again with the current time before each queued kick', async () => {
    let release = () => {};
    const first = joined(1);
    first.kick.mockReturnValue(new Promise((resolve) => (release = () => resolve({}))));
    // A second short of old enough when it joined.
    const second = { ...joined(0), user: { ...joined(0).user } };
    second.user.createdTimestamp = now - 7 * dayMs + 1000;
    second.user.id = second.id;
    const results = Promise.all([join(first), join(second as never)]);
    await vi.waitFor(() => expect(first.kick).toHaveBeenCalled());
    // The first kick takes a while: the second account comes of age while it waits.
    vi.setSystemTime(now + 2000);
    release();
    expect(await results).toEqual(['kicked', undefined]);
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

  it('gives a kicked account no auto-role, and an old one its auto-roles', async () => {
    // Real timers for the listener, with the clock still at `now`.
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(now);
    client.user = { id: botId } as never;
    guild.members.me.permissions = new PermissionsBitField(
      PermissionFlagsBits.KickMembers | PermissionFlagsBits.ManageRoles,
    );
    addAutoRole(container.db, guildId, '10', 'member', 1);
    const young = joined(1);
    client.emit(Events.GuildMemberAdd, young as never);
    await vi.waitFor(() => expect(young.kick).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(young.roles.add).not.toHaveBeenCalled();
    const old = joined(30);
    client.emit(Events.GuildMemberAdd, old as never);
    await vi.waitFor(() => expect(old.roles.add).toHaveBeenCalledWith('10', 'auto-role'));
    expect(old.kick).not.toHaveBeenCalled();
  });

  it('records screening after an unconfirmed kick, so the hourly job settles the member', async () => {
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(now);
    client.user = { id: botId } as never;
    addAutoRole(container.db, guildId, '10', 'member', 1);
    const young = { ...joined(1), pending: true };
    // A 5xx: Discord may or may not have kicked them.
    young.kick.mockRejectedValue(
      new DiscordAPIError({ code: 0, message: 'Server Error' }, 0, 500, 'DELETE', '/x', {}),
    );
    client.emit(Events.GuildMemberAdd, young as never);
    await vi.waitFor(() =>
      expect(
        container.db
          .select()
          .from(pendingScreenings)
          .where(eq(pendingScreenings.userId, young.id))
          .get(),
      ).toMatchObject({ guildId, joinedAt: young.joinedTimestamp }),
    );
    expect(
      caseByInteraction(container.db, guildId, `gate:${young.id}:${now - 1000}`),
    ).toMatchObject({ status: 'unknown' });
    expect(young.roles.add).not.toHaveBeenCalled();
  });
});
