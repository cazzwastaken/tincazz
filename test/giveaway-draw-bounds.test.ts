import { container } from '@sapphire/framework';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { closeDatabase, type Db } from '../src/db/index.js';
import { giveaway } from '../src/features/giveaways/config.js';
import { rerollGiveaway } from '../src/features/giveaways/reroll.js';
import { syncGiveaway } from '../src/features/giveaways/runner.js';
import {
  enterGiveaway,
  type Giveaway,
  getGiveaway,
  giveawayWinnerIds,
  giveawayWinners,
  markAnnounced,
  recordDraw,
} from '../src/features/giveaways/store.js';
import { logMod } from '../src/features/logs/send.js';
import { cardText } from './support/card.js';
import { testDatabase } from './support/db.js';
import { fakeGiveawayDiscord, snowflakeAt } from './support/giveaway-discord.js';
import { type GiveawayOptions, openGiveaway } from './support/giveaways.js';

vi.mock('../src/features/logs/send.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/features/logs/send.js')>()),
  logMod: vi.fn(async () => true),
  logEconomy: vi.fn(async () => undefined),
}));

// Always the first entrant left: a random pick sometimes finds the one eligible entrant below before
// the draw has to list the members.
vi.mock('node:crypto', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:crypto')>()),
  randomInt: () => 0,
}));

const minute = 60_000;
const now = Date.UTC(2026, 9, 15);

let db: Db;
let api = fakeGiveawayDiscord(() => now);

beforeEach(() => {
  db = testDatabase();
  container.db = db;
  container.logger = { debug: vi.fn(), warn: vi.fn() } as never;
  api = fakeGiveawayDiscord(() => now);
});

afterEach(() => {
  vi.clearAllMocks();
  closeDatabase(db);
});

const read = () => getGiveaway(db, '10', 1) as Giveaway;
const winners = () => giveawayWinnerIds(giveawayWinners(db, '10', 1));
const sync = (clock?: () => number) =>
  syncGiveaway(api.client, db, { guildId: '10', id: 1 }, now, clock);

/** An open giveaway due now, with `userIds` entered and in the server. */
function due(userIds: string[], options: GiveawayOptions = {}): Giveaway {
  const messageId = snowflakeAt(now - minute);
  api.seed(messageId, '20');
  const row = openGiveaway(db, '10', '20', messageId, 'Nitro', '2', now, now - minute, options);
  for (const userId of userIds) enterGiveaway(db, row, userId, 1, now - 500);
  api.join(...userIds);
  return row;
}

const ids = (count: number) => Array.from({ length: count }, (_, i) => String(1000 + i));
const memberGets = () => api.get.mock.calls.filter(([route]) => /\/members\/\d+$/.test(route));
const listGets = () => api.get.mock.calls.filter(([route]) => route.endsWith('/members'));

describe('deleted required roles', () => {
  it('ends with no winners without looking anyone up, and tells staff why', async () => {
    due(ids(30), { roles: { requiredRoleIds: ['50'], bypassRoleIds: ['60'] } });
    api.haveRoles();
    await sync();
    expect(read()).toMatchObject({ status: 'ended', entryCount: 30 });
    expect(winners()).toEqual([]);
    expect(memberGets()).toEqual([]);
    expect(listGets()).toEqual([]);
    expect(cardText(api.patch.mock.calls.at(-1)?.[1].body)).toContain('no longer exists');
    expect(cardText(api.announcements()[0]?.body)).toContain('no longer exists');
    expect(logMod).toHaveBeenCalledWith(
      '10',
      expect.objectContaining({ type: 'giveaway_ended', missingRoleIds: ['50'] }),
    );
  });

  it('leaves the reason out of a card rendered by a later sync', async () => {
    due(['7'], { roles: { requiredRoleIds: ['50'] } });
    api.haveRoles();
    api.patch.mockRejectedValueOnce(new Error('gateway hiccup'));
    await expect(sync()).rejects.toThrow('gateway hiccup');
    await sync();
    expect(cardText(api.patch.mock.calls.at(-1)?.[1].body)).not.toContain('no longer exists');
  });

  it('does not blame a role deleted after a draw that found nobody', async () => {
    due(['7'], { roles: { requiredRoleIds: ['50'] } });
    api.haveRoles('50');
    api.patch.mockRejectedValueOnce(new Error('gateway hiccup'));
    await expect(sync()).rejects.toThrow('gateway hiccup');
    api.haveRoles();
    await sync();
    expect(winners()).toEqual([]);
    expect(cardText(api.patch.mock.calls.at(-1)?.[1].body)).not.toContain('no longer exists');
    expect(cardText(api.announcements()[0]?.body)).not.toContain('no longer exists');
  });

  it('needs only one role gone when all are required', async () => {
    due(['7'], { requireAllRoles: true, roles: { requiredRoleIds: ['50', '51'] } });
    api.haveRoles('50');
    api.members.set('7', { roles: ['50'] });
    await sync();
    expect(winners()).toEqual([]);
    expect(memberGets()).toEqual([]);
  });

  it('still draws a holder of a bypass role that exists', async () => {
    due(['7', '8'], { roles: { requiredRoleIds: ['50'], bypassRoleIds: ['60'] } });
    api.haveRoles('60');
    api.members.set('8', { roles: ['60'] });
    await sync();
    expect(winners()).toEqual(['8']);
  });

  it('does not trust the role cache of an unavailable server', async () => {
    due(['7'], { roles: { requiredRoleIds: ['50'] } });
    api.haveRoles();
    api.guild.available = false;
    api.members.set('7', { roles: ['50'] });
    await sync();
    expect(winners()).toEqual(['7']);
  });

  it('refuses a reroll with that reason', async () => {
    const row = due(['7', '8'], { roles: { requiredRoleIds: ['50'] } });
    recordDraw(db, row, { winners: ['7'], entryCount: 2, poolHash: 'a' }, now);
    markAnnounced(db, read(), 1);
    api.haveRoles();
    expect(await rerollGiveaway(api.client, read(), { now })).toEqual({
      ok: false,
      reason: 'roles-gone',
    });
    expect(memberGets()).toEqual([]);
  });
});

describe('a pool of mostly ineligible entrants', () => {
  const entrants = ids(2500);

  /** Nobody but `eligible` still holds the required role. */
  function mostlyIneligible(eligible: string) {
    due(entrants, { roles: { requiredRoleIds: ['50'] } });
    api.members.set(eligible, { roles: ['50'] });
  }

  it('lists the members once instead of fetching each entrant', async () => {
    mostlyIneligible('2234');
    await sync();
    expect(winners()).toEqual(['2234']);
    expect(memberGets().length).toBeLessThanOrEqual(giveaway.maxRefusedPicks + 1);
    expect(listGets()).toHaveLength(Math.floor(entrants.length / giveaway.memberPageSize) + 1);
  });

  it('keeps the giveaway open when listing members fails', async () => {
    mostlyIneligible('2234');
    const get = api.get.getMockImplementation();
    if (!get) throw new Error('Missing get implementation');
    api.get.mockImplementation(async (route, options) => {
      // The eligible entrant cannot be picked one by one, so the draw has to list.
      if (route.endsWith('/members/2234') || route.endsWith('/members')) {
        throw new Error('gateway hiccup');
      }
      return get(route, options);
    });
    await expect(sync()).rejects.toThrow('gateway hiccup');
    expect(read()).toMatchObject({ status: 'open', nextSyncAt: now + giveaway.retryMs });
    api.get.mockImplementation(get);
    await sync();
    expect(winners()).toEqual(['2234']);
  });
});

describe('a slow draw', () => {
  it('gives the claim window from when the winners are recorded', async () => {
    due(['7'], { claimWithinMs: 10 * minute });
    const later = now + 30 * minute;
    await sync(() => later);
    expect(read().drawnAt).toBe(later);
    expect(giveawayWinners(db, '10', 1)).toMatchObject([
      { drawnAt: later, claimDeadline: later + 10 * minute },
    ]);
  });

  it('does the same for claim redraws and rerolls', async () => {
    due(['7', '8', '9'], { claimWithinMs: 10 * minute });
    await sync();
    const later = now + 60 * minute;
    await syncGiveaway(api.client, db, read(), now + 10 * minute, () => later);
    const redrawn = giveawayWinners(db, '10', 1).find((winner) => winner.round === 2);
    expect(redrawn).toMatchObject({ drawnAt: later, claimDeadline: later + 10 * minute });

    const done = later + 30 * minute;
    const result = await rerollGiveaway(api.client, read(), { now: later, clock: () => done });
    expect(result.ok).toBe(true);
    const last = giveawayWinners(db, '10', 1).find((winner) => winner.round === 3);
    expect(last).toMatchObject({ drawnAt: done, claimDeadline: done + 10 * minute });
  });
});
