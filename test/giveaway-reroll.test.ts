import { container } from '@sapphire/framework';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { closeDatabase, type Db } from '../src/db/index.js';
import { rerollGiveaway } from '../src/features/giveaways/reroll.js';
import {
  claimPrize,
  enterGiveaway,
  type Giveaway,
  getGiveaway,
  giveawayWinnerIds,
  giveawayWinners,
  markAnnounced,
  recordDraw,
  recordReroll,
} from '../src/features/giveaways/store.js';
import { testDatabase } from './support/db.js';
import { fakeGiveawayDiscord } from './support/giveaway-discord.js';
import { type GiveawayOptions, openGiveaway } from './support/giveaways.js';

const now = Date.UTC(2026, 9, 15);
const later = now + 60_000;

let db: Db;
let api = fakeGiveawayDiscord(() => now);

beforeEach(() => {
  db = testDatabase();
  container.db = db;
  container.logger = { debug: vi.fn(), warn: vi.fn() } as never;
  api = fakeGiveawayDiscord(() => now);
});

afterEach(() => {
  closeDatabase(db);
});

const read = () => getGiveaway(db, '10', 1) as Giveaway;
const current = () => giveawayWinnerIds(giveawayWinners(db, '10', 1));
const reroll = (replace?: string) => rerollGiveaway(api.client, read(), { replace, now: later });

/**
 * An ended giveaway, its result announced: `entrants` entered (and are in the server), `winners`
 * won round 1.
 */
function ended(entrants: string[], winners: string[], options: GiveawayOptions = {}): Giveaway {
  const row = openGiveaway(db, '10', '20', '30', 'Nitro', '2', now + 1000, now, {
    winnerCount: winners.length,
    ...options,
  });
  for (const userId of entrants) enterGiveaway(db, row, userId, 1, now);
  api.join(...entrants);
  const drawn = recordDraw(db, row, { winners, entryCount: entrants.length, poolHash: 'a' }, now);
  if (!drawn) throw new Error('Could not end the test giveaway');
  announced();
  return read();
}

/** The runner announced the latest round. */
const announced = () => markAnnounced(db, read(), read().round);

describe('rerollGiveaway', () => {
  it('redraws every current winner, claimed ones included, from people never drawn', async () => {
    ended(['7', '8', '9', '11'], ['7', '8'], { claimWithinMs: 600_000 });
    expect(claimPrize(db, read(), '7', now + 1)).toBe('claimed');

    const result = await reroll();
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.replaced).toEqual(['7', '8']);
    expect([...result.winners].sort()).toEqual(['11', '9']);
    expect(current().sort()).toEqual(['11', '9']);
    // The runner picks it up right away to announce round 2.
    expect(read()).toMatchObject({ round: 2, nextSyncAt: later, cardSyncedAt: null });
  });

  it('replaces only the named winner', async () => {
    ended(['7', '8', '9'], ['7', '8']);
    expect(await reroll('8')).toEqual({ ok: true, winners: ['9'], replaced: ['8'] });
    expect(current()).toEqual(['7', '9']);
  });

  it('replaces as many winners as it can draw, first drawn first', async () => {
    ended(['7', '8', '9', '11'], ['7', '8', '9']);
    expect(await reroll()).toEqual({ ok: true, winners: ['11'], replaced: ['7'] });
    expect(current().sort()).toEqual(['11', '8', '9']);
  });

  it('skips people who left or no longer meet the rules', async () => {
    ended(['7', '8', '9', '11'], ['7'], { roles: { requiredRoleIds: ['50'] } });
    api.members.delete('8');
    api.members.set('9', { roles: [] });
    api.members.set('11', { roles: ['50'] });
    expect(await reroll()).toEqual({ ok: true, winners: ['11'], replaced: ['7'] });
  });

  it('never draws someone a previous round drew', async () => {
    ended(['7', '8', '9'], ['7']);
    expect(await reroll()).toMatchObject({ ok: true, replaced: ['7'] });
    announced();
    const second = current()[0];
    const third = await reroll();
    expect(third).toMatchObject({ ok: true, replaced: [second] });
    expect(current()).toHaveLength(1);
    expect(['7', second]).not.toContain(current()[0]);
    announced();
    expect(await reroll()).toEqual({ ok: false, reason: 'no-eligible' });
  });

  it('waits until the runner announced the last redraw', async () => {
    ended(['7', '8', '9'], ['7']);
    expect(await reroll()).toMatchObject({ ok: true, replaced: ['7'] });
    const lookups = api.get.mock.calls.length;
    expect(await reroll()).toEqual({ ok: false, reason: 'busy' });
    // Refused before drawing anyone.
    expect(api.get.mock.calls.length).toBe(lookups);
    announced();
    expect(await reroll()).toMatchObject({ ok: true });
  });

  it('refuses giveaways it must not redraw', async () => {
    openGiveaway(db, '10', '20', '30', 'Nitro', '2', now + 1000, now);
    expect(await reroll()).toEqual({ ok: false, reason: 'not-ended' });
    closeDatabase(db);

    db = testDatabase();
    container.db = db;
    ended(['7', '8'], ['7'], { coinPrize: 100 });
    expect(await reroll()).toEqual({ ok: false, reason: 'coins' });
    closeDatabase(db);

    db = testDatabase();
    container.db = db;
    // A drop ends as its places fill.
    const drop = openGiveaway(db, '10', '20', '30', 'Nitro', '2', now + 1000, now, {
      kind: 'drop',
    });
    enterGiveaway(db, drop, '7', 1, now);
    expect(read().status).toBe('ended');
    expect(await reroll()).toEqual({ ok: false, reason: 'drop' });
  });

  it('refuses to replace someone who is not a current winner', async () => {
    ended(['7', '8', '9'], ['7']);
    expect(await reroll('8')).toEqual({ ok: false, reason: 'not-a-winner' });
    expect(await reroll('7')).toMatchObject({ ok: true, replaced: ['7'] });
    expect(await reroll('7')).toEqual({ ok: false, reason: 'not-a-winner' });
  });

  it('says busy when another redraw got there first', async () => {
    ended(['7', '8', '9'], ['7']);
    const get = api.get.getMockImplementation();
    if (!get) throw new Error('Missing get implementation');
    api.get.mockImplementationOnce(async (route, options) => {
      recordReroll(db, read(), { replaced: ['7'], winners: ['8'], poolHash: 'b' }, later);
      return get(route, options);
    });
    expect(await reroll()).toEqual({ ok: false, reason: 'busy' });
    expect(current()).toEqual(['8']);
    expect(read().round).toBe(2);
  });
});
