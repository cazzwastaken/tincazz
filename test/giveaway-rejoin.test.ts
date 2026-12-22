import { container } from '@sapphire/framework';
import { Collection } from 'discord.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '../src/db/index.js';
import { detailsButton, enterGiveawayButton } from '../src/features/giveaways/interactions.js';
import { rejoinedSince } from '../src/features/giveaways/requirements.js';
import { rerollGiveaway } from '../src/features/giveaways/reroll.js';
import { syncGiveaway } from '../src/features/giveaways/runner.js';
import {
  countEntrants,
  enterGiveaway,
  entryOf,
  type Giveaway,
  getGiveaway,
  giveawayWinnerIds,
  giveawayWinners,
  removeEntrant,
} from '../src/features/giveaways/store.js';
import { testDatabase } from './support/db.js';
import { fakeGiveawayDiscord, snowflakeAt } from './support/giveaway-discord.js';
import { type GiveawayOptions, openGiveaway } from './support/giveaways.js';

// A member who leaves and rejoins while the bot is offline: no leave event deleted their entry.

const hour = 3_600_000;
const guildId = '123456789012345678';
const openedAt = Date.UTC(2026, 9, 15);
const endsAt = openedAt + 10 * hour;
const oldJoin = openedAt - 1000 * hour;
const rejoin = openedAt + 5 * hour;

let db: Db;

beforeEach(() => {
  db = testDatabase();
  container.db = db;
  container.logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never;
});

const open = (options: GiveawayOptions = {}): Giveaway =>
  openGiveaway(db, guildId, '20', snowflakeAt(openedAt), 'Nitro', '2', endsAt, openedAt, {
    durationMs: endsAt - openedAt,
    ...options,
  });

describe('rejoinedSince', () => {
  const entry = { enteredAt: openedAt + hour, joinedAt: oldJoin };
  const running = { status: 'open' as const, endsAt };
  const ended = { status: 'ended' as const, endsAt };

  it('tells a new membership from the one that entered', () => {
    expect(rejoinedSince(running, entry, rejoin)).toBe(true);
    expect(rejoinedSince(running, entry, oldJoin)).toBe(false);
    expect(rejoinedSince(running, entry, oldJoin + 1000)).toBe(false);
    expect(rejoinedSince(running, entry, null)).toBe(false);
  });

  it('goes by the entry time when no join date was saved', () => {
    const old = { ...entry, joinedAt: null };
    expect(rejoinedSince(running, old, rejoin)).toBe(true);
    expect(rejoinedSince(running, old, openedAt)).toBe(false);
  });

  it('keeps an entrant who came back after the end, but not one drawn late', () => {
    expect(rejoinedSince(ended, entry, endsAt + hour)).toBe(false);
    expect(rejoinedSince(ended, entry, rejoin)).toBe(true);
    expect(rejoinedSince(running, entry, endsAt + hour)).toBe(true);
  });
});

describe('the draw and rerolls', () => {
  it('never draw someone who rejoined without entering again', async () => {
    const api = fakeGiveawayDiscord(() => endsAt, guildId);
    const row = open({ winnerCount: 2 });
    api.seed(row.messageId as string, '20');
    // All but certain to be drawn first, were the entry still good.
    enterGiveaway(db, row, '101', 1_000_000, openedAt, oldJoin);
    enterGiveaway(db, row, '102', 1, openedAt, oldJoin);
    api.members.set('101', { joinedAt: rejoin });
    api.members.set('102', { joinedAt: oldJoin });

    await syncGiveaway(api.client, db, row, endsAt);
    const ended = getGiveaway(db, guildId, row.id) as Giveaway;
    expect(giveawayWinnerIds(giveawayWinners(db, guildId, row.id))).toEqual(['102']);
    expect(await rerollGiveaway(api.client, ended, { now: endsAt + hour })).toEqual({
      ok: false,
      reason: 'no-eligible',
    });
  });

  it('still draw someone who rejoined and entered again', async () => {
    const api = fakeGiveawayDiscord(() => endsAt, guildId);
    const row = open();
    api.seed(row.messageId as string, '20');
    enterGiveaway(db, row, '101', 1, rejoin + hour, rejoin);
    api.members.set('101', { joinedAt: rejoin });
    await syncGiveaway(api.client, db, row, endsAt);
    expect(giveawayWinnerIds(giveawayWinners(db, guildId, row.id))).toEqual(['101']);
  });
});

describe('the buttons', () => {
  async function press(kind: 'e' | 'd', row: Giveaway, joinedTimestamp: number) {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(rejoin + hour);
    try {
      await (kind === 'e' ? enterGiveawayButton : detailsButton)({
        customId: `gw:${kind}:${guildId}:${row.id}`,
        guildId,
        user: { id: '501' },
        member: {
          id: '501',
          guild: { id: guildId },
          roles: { cache: new Collection() },
          joinedTimestamp,
          premiumSinceTimestamp: null,
          user: { id: '501', bot: false, createdTimestamp: 0 },
        },
        inCachedGuild: () => true,
        inRawGuild: () => false,
        reply: async () => undefined,
      } as never);
    } finally {
      vi.useRealTimers();
    }
  }

  it('Enter replaces the old entry with a new one from the new join date', async () => {
    const row = open();
    enterGiveaway(db, row, '501', 6, openedAt, oldJoin);
    await press('e', row, rejoin);
    expect(entryOf(db, row, '501')).toEqual({
      entries: 1,
      enteredAt: rejoin + hour,
      joinedAt: rejoin,
    });
  });

  it('Details drops the old entry, and leaves a current one alone', async () => {
    const row = open();
    enterGiveaway(db, row, '501', 1, openedAt, oldJoin);
    await press('d', row, oldJoin);
    expect(countEntrants(db, row)).toBe(1);
    await press('d', row, rejoin);
    expect(countEntrants(db, row)).toBe(0);
  });

  it('gives a drop spot back to whoever presses, the rejoined member included', async () => {
    const row = open({ kind: 'drop', winnerCount: 2 });
    enterGiveaway(db, row, '501', 1, openedAt, oldJoin);
    await press('e', row, rejoin);
    // Their old spot does not count as the second one.
    expect(getGiveaway(db, guildId, row.id)?.status).toBe('open');
    expect(entryOf(db, row, '501')?.joinedAt).toBe(rejoin);
  });

  it('never lifts a staff removal', async () => {
    const row = open();
    enterGiveaway(db, row, '501', 1, openedAt, oldJoin);
    removeEntrant(db, row, '501', openedAt + hour);
    await press('e', row, rejoin);
    expect(countEntrants(db, row)).toBe(0);
  });
});
