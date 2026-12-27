import { randomInt } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { container } from '@sapphire/framework';
import { ComponentType, GatewayDispatchEvents, MessageFlags, RESTJSONErrorCodes } from 'discord.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { closeDatabase, type Db, openDatabase } from '../src/db/index.js';
import { giveaways } from '../src/db/schema.js';
import { findWallet, startingBalance } from '../src/features/economy/index.js';
import { giveaway } from '../src/features/giveaways/config.js';
import { announcementNonce } from '../src/features/giveaways/discord.js';
import { poolFingerprint } from '../src/features/giveaways/draw.js';
import { createGiveawayPruneJob } from '../src/features/giveaways/job.js';
import { rerollGiveaway } from '../src/features/giveaways/reroll.js';
import { startGiveaways, syncGiveaway } from '../src/features/giveaways/runner.js';
import { blockFromGiveaways, setGiveawaySettings } from '../src/features/giveaways/settings.js';
import {
  cancelGiveaway,
  cancelGiveawayPosts,
  claimPrize,
  countEntrants,
  dueGiveaways,
  endGiveawayNow,
  enterGiveaway,
  entrantPool,
  type Giveaway,
  getGiveaway,
  giveawayWinnerIds,
  giveawayWinners,
  type NewGiveaway,
  queueGiveaway,
  recordClaimRedraw,
  recordDraw,
  recordReroll,
  refreshPendingGiveaways,
  requestGiveawayCardRefresh,
  updateGiveaway,
} from '../src/features/giveaways/store.js';
import { logEconomy, logMod } from '../src/features/logs/send.js';
import { GiveawayEventsListener } from '../src/listeners/giveaway-events.js';
import { GiveawayMemberLeaveListener } from '../src/listeners/giveaway-member-leave.js';
import { cardButtons, cardText } from './support/card.js';
import { migratedImage, testDatabase } from './support/db.js';
import {
  apiError,
  entryReactionOf,
  fakeGiveawayDiscord,
  missingAccess,
  snowflakeAt,
} from './support/giveaway-discord.js';
import { type GiveawayOptions, openGiveaway } from './support/giveaways.js';

vi.mock('node:crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:crypto')>();
  return { ...actual, randomInt: vi.fn(actual.randomInt) };
});

vi.mock('../src/features/logs/send.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/features/logs/send.js')>()),
  logMod: vi.fn(async () => true),
  logEconomy: vi.fn(async () => undefined),
}));

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;
const now = Date.UTC(2026, 9, 15);

let db: Db;
let clock = now;
let api = fakeGiveawayDiscord(() => clock);
let folder: string | undefined;
let file: string;

beforeEach(() => {
  db = testDatabase();
  container.db = db;
  container.logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never;
  clock = now;
  api = fakeGiveawayDiscord(() => clock);
});

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
  closeDatabase(db);
  if (folder) rmSync(folder, { recursive: true, force: true });
  folder = undefined;
});

/** Moves the test onto a database file, for a test that restarts by reopening it. */
function onDisk() {
  closeDatabase(db);
  folder = mkdtempSync(join(tmpdir(), 'tincazz-giveaway-test-'));
  file = join(folder, 'bot.sqlite');
  writeFileSync(file, migratedImage());
  db = openDatabase(file);
  container.db = db;
}

function reopen() {
  closeDatabase(db);
  db = openDatabase(file);
  container.db = db;
}

const read = (id = 1) => getGiveaway(db, '10', id) as Giveaway;
const sync = (at = clock, id = 1) => syncGiveaway(api.client, db, { guildId: '10', id }, at);
const winnersOf = (id = 1) => giveawayWinnerIds(giveawayWinners(db, '10', id)).sort();
const patchBody = (call = -1) => api.patch.mock.calls.at(call)?.[1].body;
const lastCard = () => cardText(patchBody());

function queue(options: Partial<NewGiveaway> = {}): Giveaway {
  return queueGiveaway(
    db,
    {
      guildId: '10',
      channelId: '20',
      creationId: snowflakeAt(now),
      hostId: '2',
      prize: 'Nitro',
      durationMs: hour,
      ...options,
    },
    now,
  );
}

/**
 * An open giveaway as the runner leaves it after publishing: posted at `postedAt` (its message a
 * snowflake of that time), due at `endsAt`, card in sync with no entries.
 */
function open(options: GiveawayOptions & { endsAt?: number; postedAt?: number } = {}): Giveaway {
  const { endsAt = now + hour, postedAt = now - minute, ...rest } = options;
  const messageId = snowflakeAt(postedAt);
  api.seed(messageId, '20');
  const row = openGiveaway(db, '10', '20', messageId, 'Nitro', '2', endsAt, postedAt, {
    durationMs: endsAt - postedAt,
    ...rest,
  });
  return updateGiveaway(db, row, {
    entryCount: 0,
    cardSyncedAt: postedAt,
    nextSyncAt: endsAt,
  }) as Giveaway;
}

/** Enters each user with one entry (or `weights`) a moment before now, and puts them in the server. */
function enter(row: Giveaway, userIds: string[], weights: number[] = []) {
  userIds.forEach((userId, index) => {
    enterGiveaway(db, row, userId, weights[index] ?? 1, now - 500);
  });
  api.join(...userIds);
}

describe('publishing', () => {
  it('posts the setup note, edits it into the card and runs the full duration from the edit', async () => {
    const row = queue();
    clock = now + 500;
    await sync(now);

    expect(api.posts).toHaveLength(1);
    expect(api.posts[0]?.body).toEqual({
      content: '🎁 Setting up Tincazz giveaway #1…',
      allowed_mentions: { parse: [] },
      nonce: row.creationId,
      enforce_nonce: true,
    });
    expect(patchBody()).toEqual({
      content: null,
      embeds: [],
      components: [expect.objectContaining({ type: ComponentType.Container })],
      flags: MessageFlags.IsComponentsV2,
      allowed_mentions: { parse: [] },
    });
    const endsAt = now + 500 + hour;
    expect(read()).toMatchObject({
      status: 'open',
      messageId: api.posts[0]?.message.id,
      endsAt,
      startsAt: null,
      entryCount: 0,
      cardSyncedAt: now,
      nextSyncAt: endsAt,
      accessFailures: 0,
    });
    // The card first went up without its end, then shows it.
    expect(lastCard()).toContain(`<t:${Math.floor(endsAt / 1000)}`);
    expect(cardButtons(patchBody()).length).toBeGreaterThan(0);
  });

  it('pings the giveaway role in the setup note only', async () => {
    queue({ pingRoleId: '55' });
    await sync(now);

    expect(api.posts[0]?.body).toMatchObject({
      content: '🎁 Setting up Tincazz giveaway #1… <@&55>',
      allowed_mentions: { parse: [], roles: ['55'] },
    });
    for (const [, { body }] of api.patch.mock.calls) {
      expect(body).toMatchObject({ content: null, allowed_mentions: { parse: [] } });
    }
    expect(read().status).toBe('open');
  });

  it('reuses a setup note whose response was lost, found past the first history page', async () => {
    queue({ pingRoleId: '55' });
    const post = api.post.getMockImplementation();
    if (!post) throw new Error('Missing post implementation');
    api.post.mockImplementationOnce(async (route, options) => {
      await post(route, options);
      throw new Error('Send response lost');
    });
    await expect(sync(now)).rejects.toThrow('Send response lost');
    expect(read()).toMatchObject({
      status: 'publishing',
      messageId: null,
      nextSyncAt: now + giveaway.publishRetryMs,
    });

    const note = api.posts[0]?.message.id;
    for (let i = 0; i < 100; i++) {
      api.seed(snowflakeAt(now + 1000, i), '20', { author: { id: '9', bot: false } });
    }
    clock = now + 5000;
    await sync(now + 5000);
    expect(api.history).toHaveBeenCalledTimes(3);
    expect(api.posts).toHaveLength(1);
    expect(read()).toMatchObject({ status: 'open', messageId: note, endsAt: now + 5000 + hour });
  });

  it('reads the opening time back from a card edited before a crash', async () => {
    const row = queue();
    const messageId = snowflakeAt(now);
    api.seed(messageId, '20', {
      edited_timestamp: new Date(now + 2000).toISOString(),
      components: [{ type: 17, components: [{ type: 10, content: '-# Giveaway #1' }] }],
    });
    updateGiveaway(db, row, { messageId });

    await sync(now + 5000);
    expect(api.posts).toHaveLength(0);
    expect(read()).toMatchObject({ status: 'open', endsAt: now + 2000 + hour });
    // Only the render with the end time.
    expect(api.patch).toHaveBeenCalledTimes(1);
  });

  it('keeps publishing when Discord returns the edit without the card', async () => {
    queue();
    api.patch.mockResolvedValueOnce({
      embeds: [],
      components: [],
      edited_timestamp: null,
    } as never);
    await expect(sync(now)).rejects.toThrow('Missing giveaway publication data');
    expect(read()).toMatchObject({
      status: 'publishing',
      endsAt: null,
      nextSyncAt: now + giveaway.publishRetryMs,
    });
  });

  it('starts a scheduled giveaway when due, with a fresh creation ID', async () => {
    const startsAt = now + hour;
    const row = queue({ startsAt });
    expect(row.status).toBe('scheduled');
    await sync(now);
    expect(api.post).not.toHaveBeenCalled();
    expect(read()).toMatchObject({ status: 'scheduled', nextSyncAt: startsAt });

    clock = startsAt;
    await sync(startsAt);
    expect(api.posts).toHaveLength(1);
    expect(read()).toMatchObject({ status: 'open', startsAt: null, endsAt: startsAt + hour });
    expect(read().creationId).not.toBe(row.creationId);
    expect(api.posts[0]?.body.nonce).toBe(read().creationId);
  });

  it('never posts a giveaway cancelled while scheduled', async () => {
    queue({ startsAt: now + hour });
    cancelGiveaway(db, '10', 1, now);
    await sync(now);
    expect(api.post).not.toHaveBeenCalled();
    expect(api.patch).not.toHaveBeenCalled();
    expect(read()).toMatchObject({ status: 'cancelled', messageId: null, nextSyncAt: null });
  });

  it('posts a giveaway cancelled while publishing as cancelled, without its ping', async () => {
    queue({ pingRoleId: '55' });
    cancelGiveaway(db, '10', 1, now);
    await sync(now);
    expect(api.posts[0]?.body).toMatchObject({
      content: '🎁 Setting up Tincazz giveaway #1…',
      allowed_mentions: { parse: [] },
    });
    expect(lastCard()).toContain('Giveaway cancelled');
    expect(cardButtons(patchBody())).toEqual([]);
    expect(read()).toMatchObject({ status: 'cancelled', nextSyncAt: null });
  });
});

describe('open giveaways', () => {
  it('imports a legacy giveaway’s reactors once, past 100 and with super reactions', async () => {
    const row = open();
    updateGiveaway(db, row, { legacyReactions: true, cardSyncedAt: null });
    const message = api.messages.get(row.messageId as string);
    if (!message) throw new Error('Missing post');
    message.reactions = [entryReactionOf(101, 2)];
    const user = (id: number, bot = false) => ({ id: String(id), bot });
    api.reactors.mockImplementation((query) => {
      if (query.get('type') === '1') return [user(101), user(102)];
      if (query.get('after') === '100') return [user(101)];
      return Array.from({ length: 100 }, (_, i) => user(i + 1, i === 0));
    });

    await sync(now);
    expect(api.reactors.mock.calls.map(([query]) => [...query])).toEqual([
      [
        ['type', '0'],
        ['limit', '100'],
      ],
      [
        ['type', '0'],
        ['limit', '100'],
        ['after', '100'],
      ],
      [
        ['type', '1'],
        ['limit', '100'],
      ],
    ]);
    // Users 3 to 102: not the bot (1) or the host (2).
    expect(countEntrants(db, row)).toBe(100);
    expect(read()).toMatchObject({ legacyReactions: false, entryCount: 100, cardSyncedAt: now });
    expect(lastCard()).toContain('**Entrants:** 100');
    expect(cardButtons(patchBody()).length).toBeGreaterThan(0);

    await sync(now + minute);
    expect(api.reactors).toHaveBeenCalledTimes(3);
  });

  it('re-renders the card only when the entry count moved', async () => {
    const row = open();
    await sync(now);
    expect(api.patch).not.toHaveBeenCalled();
    expect(read().nextSyncAt).toBe(row.endsAt);

    enter(row, ['7', '8']);
    requestGiveawayCardRefresh(db, row, now);
    await sync(now + giveaway.debounceMs);
    expect(api.patch).toHaveBeenCalledTimes(1);
    expect(lastCard()).toContain('**Entrants:** 2');
    expect(read()).toMatchObject({
      entryCount: 2,
      cardSyncedAt: now + giveaway.debounceMs,
      nextSyncAt: row.endsAt,
    });

    await sync(now + minute);
    expect(api.patch).toHaveBeenCalledTimes(1);
  });

  it('keeps the card dirty when it changes while an edit is in flight', async () => {
    const row = open();
    enter(row, ['7']);
    api.patch.mockImplementationOnce(async () => {
      enterGiveaway(db, row, '8', 1, now);
      requestGiveawayCardRefresh(db, row, now);
      return {} as never;
    });
    await sync(now);
    expect(read().nextSyncAt).toBe(now + giveaway.debounceMs);
    await sync(now + giveaway.debounceMs);
    expect(api.patch).toHaveBeenCalledTimes(2);
    expect(lastCard()).toContain('**Entrants:** 2');
    expect(read()).toMatchObject({ entryCount: 2, nextSyncAt: row.endsAt });

    enter(row, ['9']);
    api.patch.mockImplementationOnce(async () => {
      endGiveawayNow(db, row, now + 5000);
      return {} as never;
    });
    await sync(now + 5000);
    // The end now is not pushed back to the old end time, and the card is drawn again.
    expect(read()).toMatchObject({
      endsAt: now + 5000,
      nextSyncAt: now + 5000,
      cardSyncedAt: null,
    });
  });

  it('spaces edits of an old card and waits out 30046 without counting an access failure', async () => {
    const row = open({ postedAt: now - 2 * hour, endsAt: now + day });
    updateGiveaway(db, row, { cardSyncedAt: now - minute });
    enter(row, ['7']);
    await sync(now);
    expect(api.patch).not.toHaveBeenCalled();
    const editAt = now - minute + giveaway.oldCardRefreshMs;
    expect(read().nextSyncAt).toBe(editAt);

    await sync(editAt);
    expect(api.patch).toHaveBeenCalledTimes(1);
    expect(read()).toMatchObject({ entryCount: 1, cardSyncedAt: editAt });

    enter(row, ['8']);
    const later = editAt + giveaway.oldCardRefreshMs;
    api.patch.mockRejectedValueOnce(
      apiError(RESTJSONErrorCodes.MaximumNumberOfEditsToMessagesOlderThanOneHourReached, 400),
    );
    await sync(later);
    expect(read()).toMatchObject({
      status: 'open',
      entryCount: 1,
      accessFailures: 0,
      nextSyncAt: later + giveaway.oldCardRefreshMs,
    });
  });
});

describe('the draw', () => {
  it('draws only entrants still in the server who still meet the rules', async () => {
    const row = open({
      endsAt: now,
      winnerCount: 3,
      roles: { requiredRoleIds: ['50'], bypassRoleIds: ['60'] },
    });
    enter(row, ['7', '8', '9', '11', '12']);
    api.members.delete('7'); // left the server
    api.members.set('8', { roles: [] }); // lost the required role
    api.members.set('9', { roles: ['50'] }); // blocked from the server's giveaways
    blockFromGiveaways(db, '10', 'user', '9');
    api.members.set('11', { roles: ['50'] });
    api.members.set('12', { roles: ['60'] }); // bypasses the required role

    await sync(now);
    const poolHash = poolFingerprint(
      ['7', '8', '9', '11', '12'].map((userId) => ({ userId, weight: 1 })),
    );
    expect(read()).toMatchObject({
      status: 'ended',
      round: 1,
      announcedRound: 1,
      entryCount: 5,
      poolHash,
      nextSyncAt: null,
    });
    expect(winnersOf()).toEqual(['11', '12']);
    expect(lastCard()).toContain('<@11>');
    expect(cardButtons(patchBody())).toEqual([]);

    const [announcement] = api.announcements();
    expect(api.announcements()).toHaveLength(1);
    expect(announcement?.body).toMatchObject({
      message_reference: { message_id: row.messageId, fail_if_not_exists: false },
      nonce: announcementNonce(row, 1),
      enforce_nonce: true,
    });
    expect(announcementNonce(row, 1).length).toBeLessThanOrEqual(25);
    const mentions = announcement?.body.allowed_mentions as { parse: []; users: string[] };
    expect(mentions.parse).toEqual([]);
    expect([...mentions.users].sort()).toEqual(['11', '12']);
    expect(logMod).toHaveBeenCalledWith(
      '10',
      expect.objectContaining({
        type: 'giveaway_ended',
        actorId: null,
        entryCount: 5,
        poolHash,
        coinPrize: null,
      }),
    );
    expect(logEconomy).not.toHaveBeenCalled();
  });

  it('weighs each entrant by their entries', async () => {
    const row = open({ endsAt: now });
    enter(row, ['7', '8'], [3, 1]);
    vi.mocked(randomInt).mockImplementationOnce(((max: number) => max - 2) as never);
    await sync(now);
    // Four entries in all: picks 0 to 2 are user 7's.
    expect(randomInt).toHaveBeenCalledWith(4);
    expect(winnersOf()).toEqual(['7']);
  });

  it('ends without a winner when no one is eligible, and says so', async () => {
    const row = open({ endsAt: now });
    enter(row, ['7']);
    api.members.delete('7');
    await sync(now);
    expect(read()).toMatchObject({ status: 'ended', entryCount: 1 });
    expect(winnersOf()).toEqual([]);
    const [announcement] = api.announcements();
    expect(cardText(announcement?.body)).toContain('No one eligible');
    expect(announcement?.body.allowed_mentions).toMatchObject({ users: [] });
  });

  it('keeps the giveaway open when a member lookup fails for another reason', async () => {
    const row = open({ endsAt: now });
    enter(row, ['7']);
    api.members.set('7', new Error('gateway hiccup'));
    await expect(sync(now)).rejects.toThrow('gateway hiccup');
    expect(read()).toMatchObject({ status: 'open', nextSyncAt: now + giveaway.retryMs });
    expect(giveawayWinners(db, '10', 1)).toEqual([]);

    api.join('7');
    await sync(now + giveaway.retryMs);
    expect(winnersOf()).toEqual(['7']);
  });

  it('drops the draw when the post is deleted while it runs', async () => {
    const row = open({ endsAt: now });
    enter(row, ['7']);
    const get = api.get.getMockImplementation();
    if (!get) throw new Error('Missing get implementation');
    api.get.mockImplementationOnce(async (route, options) => {
      cancelGiveawayPosts(db, '10', [row.messageId as string]);
      return get(route, options);
    });
    await sync(now);
    expect(read()).toMatchObject({ status: 'deleted', nextSyncAt: null });
    expect(giveawayWinners(db, '10', 1)).toEqual([]);
    expect(api.post).not.toHaveBeenCalled();
  });

  it('drops a giveaway whose post was deleted while the bot was away, paying nothing', async () => {
    const row = open({ endsAt: now, coinPrize: 100 });
    enter(row, ['7']);
    // No delete event reached the bot: the post is just gone.
    api.messages.delete(row.messageId as string);
    await sync(now);
    expect(read()).toMatchObject({ status: 'deleted', nextSyncAt: null, accessFailures: 0 });
    expect(giveawayWinners(db, '10', 1)).toEqual([]);
    expect(findWallet(db, '10', '7')).toBeUndefined();
    expect(api.get.mock.calls.filter(([route]) => route.includes('/members/'))).toEqual([]);
    expect(api.post).not.toHaveBeenCalled();
    expect(logMod).not.toHaveBeenCalled();
    expect(logEconomy).not.toHaveBeenCalled();
  });

  it('pays a coin prize once, however often the sync repeats', async () => {
    const row = open({ endsAt: now, coinPrize: 100 });
    enter(row, ['7']);
    api.patch.mockRejectedValueOnce(new Error('Discord unavailable'));
    await expect(sync(now)).rejects.toThrow('Discord unavailable');
    expect(read()).toMatchObject({ status: 'ended', nextSyncAt: now + giveaway.retryMs });
    expect(findWallet(db, '10', '7')?.balance).toBe(startingBalance + 100);

    await sync(now + giveaway.retryMs);
    await sync(now + 2 * giveaway.retryMs);
    expect(findWallet(db, '10', '7')?.balance).toBe(startingBalance + 100);
    expect(logEconomy).toHaveBeenCalledTimes(1);
    expect(logEconomy).toHaveBeenCalledWith(
      '10',
      expect.objectContaining({
        type: 'giveaway_payout',
        coinsEach: 100,
        winners: ['7'],
        total: 100,
      }),
    );
  });

  it('settles an overdue giveaway at startup and keeps its winner across a restart', async () => {
    onDisk();
    const row = open({ endsAt: now - 500 });
    enterGiveaway(db, row, '7', 1, now - 1000);
    api.join('7');
    updateGiveaway(db, read(), { nextSyncAt: now + minute });
    reopen();

    api.patch.mockRejectedValueOnce(new Error('Discord temporarily unavailable'));
    vi.useFakeTimers({ now });
    let stop = startGiveaways(api.client);
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(read()).toMatchObject({ status: 'ended', endsAt: now - 500, entryCount: 1 });
      expect(winnersOf()).toEqual(['7']);
      expect(container.logger.warn).toHaveBeenCalledTimes(1);
      stop();

      reopen();
      stop = startGiveaways(api.client);
      await vi.advanceTimersByTimeAsync(0);
      const lookups = api.get.mock.calls.filter(([route]) => route.includes('/members/'));
      expect(lookups).toHaveLength(1);
      expect(api.patch).toHaveBeenCalledTimes(2);
      expect(lastCard()).toContain('<@7>');
      expect(api.announcements()).toHaveLength(1);
      expect(read()).toMatchObject({ nextSyncAt: null, announcedRound: 1 });
      expect(giveawayWinners(db, '10', 1)).toHaveLength(1);
    } finally {
      stop();
    }
  });
});

describe('delivering the result', () => {
  it('posts the announcement once, even when the first response was lost', async () => {
    const row = open({ endsAt: now });
    enter(row, ['7']);
    const post = api.post.getMockImplementation();
    if (!post) throw new Error('Missing post implementation');
    api.post.mockImplementationOnce(async (route, options) => {
      await post(route, options);
      throw new Error('Response lost');
    });
    await expect(sync(now)).rejects.toThrow('Response lost');
    expect(read()).toMatchObject({ status: 'ended', announcedRound: 0 });

    await sync(now + giveaway.retryMs);
    await sync(now + 2 * giveaway.retryMs);
    expect(api.post).toHaveBeenCalledTimes(2);
    expect(api.announcements()).toHaveLength(1);
    expect(read()).toMatchObject({ announcedRound: 1, nextSyncAt: null });
  });

  it('gives the winner role before announcing, and loses nothing to a crash between steps', async () => {
    setGiveawaySettings(db, '10', { dmWinners: true }, now);
    const row = open({ endsAt: now, winnerRoleId: '77' });
    enter(row, ['7']);
    const won = { userId: '7', roleId: '77', add: true, reason: 'Won giveaway #1' };

    // Stopped after the role step: the announcement never left.
    api.post.mockRejectedValueOnce(new Error('Process stopped'));
    await expect(sync(now)).rejects.toThrow('Process stopped');
    expect(api.roles).toEqual([won]);
    expect(api.put.mock.invocationCallOrder[0]).toBeLessThan(
      api.post.mock.invocationCallOrder[0] as number,
    );
    expect(read()).toMatchObject({ status: 'ended', announcedRound: 0 });
    expect(api.dms).toEqual([]);

    // Stopped after the announcement went out, before it was recorded.
    const post = api.post.getMockImplementation();
    if (!post) throw new Error('Missing post implementation');
    api.post.mockImplementationOnce(async (route, options) => {
      await post(route, options);
      throw new Error('Process stopped');
    });
    await expect(sync(now + giveaway.retryMs)).rejects.toThrow('Process stopped');
    expect(api.announcements()).toHaveLength(1);
    expect(read().announcedRound).toBe(0);
    expect(api.dms).toEqual([]);

    await sync(now + 2 * giveaway.retryMs);
    await sync(now + 3 * giveaway.retryMs);
    expect(api.announcements()).toHaveLength(1);
    expect(read()).toMatchObject({ announcedRound: 1, nextSyncAt: null, accessFailures: 0 });
    expect(api.dms.map((dm) => dm.userId)).toEqual(['7']);
    // Each retry gave the role again (idempotent), and nothing took it back.
    expect(api.roles).toEqual([won, won, won]);
  });

  it('sends the DMs of an announced round that a crash cut off', async () => {
    const row = open({ endsAt: now, winnerCount: 2 });
    enter(row, ['7', '8']);
    await sync(now);
    expect(read().announcedRound).toBe(1);
    // DMs were off for that sync: announced, no DM stamped, as a crash right after the
    // announcement leaves it.
    setGiveawaySettings(db, '10', { dmWinners: true }, now);
    await sync(now + minute);
    await sync(now + 2 * minute);
    expect(api.dms.map((dm) => dm.userId).sort()).toEqual(['7', '8']);
    expect(api.announcements()).toHaveLength(1);
  });

  it('never DMs winners of a draw older than the DM window when DMs are turned on later', async () => {
    const row = open({ endsAt: now, winnerCount: 2 });
    enter(row, ['7', '8']);
    await sync(now);
    setGiveawaySettings(db, '10', { dmWinners: true }, now);
    // Something re-syncs the giveaway long after the draw (a claim redraw, a repeat, ...).
    updateGiveaway(db, read(), { nextSyncAt: now });
    await sync(now + giveaway.dmWindowMs + minute);
    expect(api.dms).toHaveLength(0);
  });

  it('delivers every round a sync finds unannounced, in order, each once', async () => {
    setGiveawaySettings(db, '10', { dmWinners: true }, now);
    const claimWithinMs = 10 * minute;
    const row = open({ endsAt: now, winnerCount: 2, winnerRoleId: '77', claimWithinMs });
    recordDraw(db, row, { winners: ['7', '8'], entryCount: 4, poolHash: 'a' }, now);
    await sync(now);
    expect(read()).toMatchObject({ round: 1, announcedRound: 1 });
    expect(api.dms.map((dm) => dm.userId)).toEqual(['7', '8']);

    // Two redraws land before the next sync: a reroll of 7, then 8's claim window runs out.
    const rerolled = recordReroll(
      db,
      read(),
      { replaced: ['7'], winners: ['9'], poolHash: 'b' },
      now + minute,
    );
    expect(rerolled?.round).toBe(2);
    const redrawn = recordClaimRedraw(
      db,
      read(),
      { replaced: ['8'], winners: ['11'], poolHash: 'c' },
      now + claimWithinMs,
    );
    expect(redrawn?.round).toBe(3);

    await sync(now + claimWithinMs);
    const won = (userId: string) => ({
      userId,
      roleId: '77',
      add: true,
      reason: 'Won giveaway #1',
    });
    const lost = (userId: string) => ({
      userId,
      roleId: '77',
      add: false,
      reason: 'Replaced as winner of giveaway #1',
    });
    expect(api.roles).toEqual([won('7'), won('8'), lost('7'), won('9'), lost('8'), won('11')]);
    const announcements = api.announcements();
    expect(announcements).toHaveLength(3);
    expect(announcements[1]?.body).toMatchObject({
      nonce: announcementNonce(row, 2),
      allowed_mentions: { users: ['9'] },
    });
    expect(announcements[2]?.body).toMatchObject({
      nonce: announcementNonce(row, 3),
      allowed_mentions: { users: ['11'] },
    });
    expect(api.dms.map((dm) => dm.userId)).toEqual(['7', '8', '9', '11']);
    expect(read()).toMatchObject({
      round: 3,
      announcedRound: 3,
      // Both windows run from the announcements, 9's too, though it was drawn earlier.
      nextSyncAt: now + 2 * claimWithinMs,
    });

    await sync(now + claimWithinMs + 1);
    expect(api.announcements()).toHaveLength(3);
    expect(api.dms).toHaveLength(4);
    expect(api.roles).toHaveLength(6);
  });

  it('DMs winners when the server turned DMs on, once, and shrugs off closed DMs', async () => {
    setGiveawaySettings(db, '10', { dmWinners: true }, now);
    const row = open({ endsAt: now, winnerCount: 2 });
    enter(row, ['7', '8']);
    api.dmBlocked.add('8');
    await sync(now);
    expect(read()).toMatchObject({ status: 'ended', nextSyncAt: null, accessFailures: 0 });
    expect(api.dms.map((dm) => dm.userId)).toEqual(['7']);
    expect(api.dms[0]?.body.allowed_mentions).toEqual({ parse: [] });
    expect(cardText(api.dms[0]?.body)).toContain('Test server');
    expect(giveawayWinners(db, '10', 1).every((winner) => winner.dmAt === now)).toBe(true);

    updateGiveaway(db, read(), { cardSyncedAt: null });
    await sync(now + minute);
    const opened = api.post.mock.calls.filter(([route]) => route === '/users/@me/channels');
    expect(opened).toHaveLength(2);
    expect(api.dms).toHaveLength(1);
  });

  it('names the host in a winner DM from the cache, as the server shows them first', async () => {
    setGiveawaySettings(db, '10', { dmWinners: true }, now);
    api.cachedUsers.set('2', { globalName: 'Global Host', username: 'host' });
    api.cachedMembers.set('2', { displayName: 'Server Host' });
    const row = open({ endsAt: now });
    enter(row, ['7']);
    await sync(now);
    expect(cardText(api.dms[0]?.body)).toContain('**Server Host**');

    api.cachedMembers.clear();
    const next = open({ endsAt: now, postedAt: now - 2 * minute });
    enter(next, ['8']);
    await sync(now, next.id);
    expect(cardText(api.dms[1]?.body)).toContain('**Global Host**');
    expect(api.get.mock.calls.filter(([route]) => route.includes('/members/2'))).toEqual([]);
  });

  it('sends no DM when the server has them off', async () => {
    const row = open({ endsAt: now });
    enter(row, ['7']);
    await sync(now);
    expect(winnersOf()).toEqual(['7']);
    expect(api.dms).toEqual([]);
    expect(giveawayWinners(db, '10', 1)[0]?.dmAt).toBeNull();
  });

  it('gives the winner role and moves it to the new winner of a reroll', async () => {
    const row = open({ endsAt: now, winnerRoleId: '77' });
    enter(row, ['7', '8']);
    vi.mocked(randomInt).mockImplementationOnce((() => 0) as never);
    await sync(now);
    expect(api.roles).toEqual([
      { userId: '7', roleId: '77', add: true, reason: 'Won giveaway #1' },
    ]);

    const reroll = await rerollGiveaway(api.client, row, { now: now + minute });
    expect(reroll).toEqual({ ok: true, winners: ['8'], replaced: ['7'] });
    await sync(now + minute);
    expect(api.roles.slice(1)).toEqual([
      { userId: '7', roleId: '77', add: false, reason: 'Replaced as winner of giveaway #1' },
      { userId: '8', roleId: '77', add: true, reason: 'Won giveaway #1' },
    ]);
    expect(api.announcements()).toHaveLength(2);
    expect(cardText(api.announcements()[1]?.body)).toContain('New winners');
  });

  it('stops giving the winner role quietly when the bot cannot manage it', async () => {
    const row = open({ endsAt: now, winnerCount: 2, winnerRoleId: '77' });
    enter(row, ['7', '8']);
    api.put.mockRejectedValueOnce(apiError(RESTJSONErrorCodes.MissingPermissions, 403));
    await sync(now);
    expect(api.put).toHaveBeenCalledTimes(1);
    expect(read()).toMatchObject({ status: 'ended', accessFailures: 0, nextSyncAt: null });
  });

  it('queues the next run of a repeating giveaway once', async () => {
    const postedAt = now - hour;
    const row = open({ endsAt: now, postedAt, repeatEveryMs: day });
    enter(row, ['7']);
    await sync(now);
    updateGiveaway(db, read(), { cardSyncedAt: null });
    await sync(now + minute);
    const all = db.select().from(giveaways).all();
    expect(all).toHaveLength(2);
    expect(read(2)).toMatchObject({
      status: 'scheduled',
      prize: 'Nitro',
      startsAt: postedAt + day,
      nextSyncAt: postedAt + day,
      repeatEveryMs: day,
    });
    expect(read().repeatedAt).toBe(now);
  });

  it('redraws winners who miss their claim window, up to the redraw limit', async () => {
    const claimWithinMs = 10 * minute;
    const row = open({ endsAt: now, winnerCount: 2, claimWithinMs });
    enter(row, ['7', '8', '9', '11', '12', '13']);
    await sync(now);
    const first = giveawayWinners(db, '10', 1);
    expect(first.map((winner) => winner.claimDeadline)).toEqual([
      now + claimWithinMs,
      now + claimWithinMs,
    ]);
    expect(read().nextSyncAt).toBe(now + claimWithinMs);
    const keeper = first[0]?.userId as string;
    expect(claimPrize(db, row, keeper, now + minute)).toBe('claimed');

    let at = now + claimWithinMs;
    const lastRound = 1 + giveaway.maxClaimRedraws;
    for (let round = 2; round <= lastRound; round++) {
      await sync(at);
      // The last round's winner gets no claim window: no redraw could follow it.
      expect(read()).toMatchObject({
        round,
        announcedRound: round,
        nextSyncAt: round < lastRound ? at + claimWithinMs : null,
      });
      expect(winnersOf()).toHaveLength(2);
      expect(winnersOf()).toContain(keeper);
      at += claimWithinMs;
    }
    expect(api.announcements()).toHaveLength(1 + giveaway.maxClaimRedraws);
    expect(logMod).toHaveBeenCalledWith(
      '10',
      expect.objectContaining({ type: 'giveaway_rerolled', actorId: null, round: 2 }),
    );

    // Out of redraws: the last winner keeps the place, with no deadline to miss.
    const last = winnersOf();
    expect(
      giveawayWinners(db, '10', 1).every((w) => w.claimDeadline === null || w.state !== 'won'),
    ).toBe(true);
    await sync(at);
    expect(read()).toMatchObject({ round: lastRound, nextSyncAt: null });
    expect(winnersOf()).toEqual(last);
    expect(api.announcements()).toHaveLength(lastRound);
  });

  it('redraws a winner of a round within the cap after rerolls moved the giveaway past it', async () => {
    const claimWithinMs = 10 * minute;
    const row = open({ endsAt: now, winnerCount: 2, claimWithinMs });
    enter(row, ['7', '8', '9', '11', '12', '13']);
    recordDraw(db, row, { winners: ['7', '8'], entryCount: 6, poolHash: 'a' }, now);
    await sync(now);
    const deadlineOf = (userId: string) =>
      giveawayWinners(db, '10', 1).find((winner) => winner.userId === userId)?.claimDeadline;

    // Two staff rerolls of 7's place: round 3, whose winner still gets a claim window.
    const first = await rerollGiveaway(api.client, row, { replace: '7', now: now + minute });
    if (!first.ok) throw new Error(first.reason);
    await sync(now + minute);
    const second = await rerollGiveaway(api.client, row, {
      replace: first.winners[0],
      now: now + 2 * minute,
    });
    if (!second.ok) throw new Error(second.reason);
    await sync(now + 2 * minute);
    const third = second.winners[0] as string;
    expect(read().round).toBe(3);
    expect(deadlineOf(third)).toBe(now + 2 * minute + claimWithinMs);

    // 8's window runs out: the claim redraw takes the giveaway to round 4, past the cap.
    await sync(now + claimWithinMs);
    expect(read()).toMatchObject({
      round: 4,
      announcedRound: 4,
      nextSyncAt: now + 2 * minute + claimWithinMs,
    });
    expect(giveawayWinners(db, '10', 1).find((winner) => winner.round === 4)).toMatchObject({
      state: 'won',
      claimDeadline: null,
    });

    // The round 3 winner was promised the same: their place goes on too.
    await sync(now + 2 * minute + claimWithinMs);
    expect(read()).toMatchObject({ round: 5, announcedRound: 5, nextSyncAt: null });
    const standing = giveawayWinners(db, '10', 1).filter((winner) => winner.state !== 'replaced');
    expect(standing.map((winner) => winner.round).sort()).toEqual([4, 5]);
    expect(standing.every((winner) => winner.claimDeadline === null)).toBe(true);
    expect(standing.map((winner) => winner.userId)).not.toContain(third);
    expect(api.announcements()).toHaveLength(5);
  });

  it('runs each claim window from its announcement, however late that is', async () => {
    setGiveawaySettings(db, '10', { dmWinners: true }, now);
    const claimWithinMs = 10 * minute;
    const row = open({ endsAt: now, claimWithinMs });
    enter(row, ['7', '8']);
    const post = api.post.getMockImplementation();
    if (!post) throw new Error('Missing post implementation');
    const refuse = async () => {
      throw missingAccess();
    };
    const holder = () => giveawayWinners(db, '10', 1).find((winner) => winner.state === 'won');
    const shown = (at: number) => `<t:${Math.floor((at + claimWithinMs) / 1000)}:R>`;

    // Every try after the window drawn with the winner has passed renews it, card included.
    api.post.mockImplementation(refuse);
    let at = now;
    for (let attempt = 0; attempt < 3; attempt++) {
      await expect(sync(at)).rejects.toThrow();
      expect(holder()?.claimDeadline).toBe(at + claimWithinMs);
      expect(lastCard()).toContain(shown(at));
      at += 2 * claimWithinMs;
    }
    const first = holder()?.userId as string;

    api.post.mockImplementation(post);
    await sync(at);
    expect(read()).toMatchObject({ round: 1, announcedRound: 1, nextSyncAt: at + claimWithinMs });
    expect(winnersOf()).toEqual([first]);
    expect(api.announcements()).toHaveLength(1);
    for (const text of [
      lastCard(),
      cardText(api.announcements()[0]?.body),
      cardText(api.dms[0]?.body),
    ]) {
      expect(text).toContain(shown(at));
    }

    // Announced: another sync leaves the window alone, and it runs out on time.
    await sync(at + minute);
    expect(holder()?.claimDeadline).toBe(at + claimWithinMs);

    // The redraw's own announcement is late too.
    at += claimWithinMs;
    api.post.mockImplementation(refuse);
    await expect(sync(at)).rejects.toThrow();
    expect(read()).toMatchObject({ round: 2, announcedRound: 1 });
    api.post.mockImplementation(post);
    at += 2 * claimWithinMs;
    await sync(at);
    const second = holder()?.userId as string;
    expect(second).not.toBe(first);
    expect(read()).toMatchObject({ round: 2, announcedRound: 2 });
    expect(holder()?.claimDeadline).toBe(at + claimWithinMs);
    expect(claimPrize(db, row, second, at + claimWithinMs - 1)).toBe('claimed');
  });

  it('renews the window of a rerolled winner announced late, not the standing one', async () => {
    const claimWithinMs = 10 * minute;
    const row = open({ endsAt: now, winnerCount: 2, claimWithinMs });
    recordDraw(db, row, { winners: ['7', '8'], entryCount: 3, poolHash: 'a' }, now);
    await sync(now);
    recordReroll(db, read(), { replaced: ['7'], winners: ['9'], poolHash: 'b' }, now + minute);
    await sync(now + 5 * minute);
    const deadlines = giveawayWinners(db, '10', 1)
      .filter((winner) => winner.state === 'won')
      .map((winner) => [winner.userId, winner.claimDeadline]);
    expect(deadlines).toEqual([
      ['8', now + claimWithinMs],
      ['9', now + 5 * minute + claimWithinMs],
    ]);
  });

  it('redraws no claim when the post was deleted while the bot was away', async () => {
    const claimWithinMs = 10 * minute;
    const row = open({ endsAt: now, claimWithinMs });
    enter(row, ['7', '8']);
    await sync(now);
    const [winner] = winnersOf();
    api.messages.delete(row.messageId as string);

    await sync(now + claimWithinMs);
    expect(read()).toMatchObject({ status: 'ended', round: 1, nextSyncAt: null });
    expect(winnersOf()).toEqual([winner]);
    expect(api.announcements()).toHaveLength(1);
  });
});

describe('failures', () => {
  it('edits a cancelled giveaway’s card, retrying after a failure', async () => {
    const row = open();
    cancelGiveaway(db, '10', row.id, now);
    api.patch.mockRejectedValueOnce(new Error('unavailable'));
    await expect(sync(now)).rejects.toThrow('unavailable');
    expect(read()).toMatchObject({ status: 'cancelled', nextSyncAt: now + giveaway.retryMs });

    await sync(now + giveaway.retryMs);
    expect(lastCard()).toContain('Giveaway cancelled');
    expect(read()).toMatchObject({ status: 'cancelled', nextSyncAt: null });
  });

  it('abandons a giveaway whose post was deleted', async () => {
    const row = open();
    enter(row, ['7']);
    api.messages.delete(row.messageId as string);
    await sync(now);
    expect(read()).toMatchObject({ status: 'deleted', nextSyncAt: null, accessFailures: 0 });
  });

  it('backs off after access errors, keeps that schedule, then resumes the draw', async () => {
    const row = open({ endsAt: now });
    enter(row, ['7']);
    api.get.mockRejectedValueOnce(missingAccess()).mockRejectedValueOnce(missingAccess());
    await expect(sync(now)).rejects.toThrow();
    expect(read()).toMatchObject({
      status: 'open',
      accessFailures: 1,
      nextSyncAt: now + giveaway.accessRetryMs,
    });

    requestGiveawayCardRefresh(db, row, now + 1000);
    refreshPendingGiveaways(db, now + 1000);
    expect(dueGiveaways(db, now + 1000, 5)).toEqual([]);

    const retryAt = now + giveaway.accessRetryMs;
    await expect(sync(retryAt)).rejects.toThrow();
    expect(read()).toMatchObject({
      accessFailures: 2,
      nextSyncAt: retryAt + 2 * giveaway.accessRetryMs,
    });

    await sync(retryAt + 2 * giveaway.accessRetryMs);
    expect(read()).toMatchObject({ status: 'ended', accessFailures: 0, nextSyncAt: null });
    expect(winnersOf()).toEqual(['7']);
  });

  it('keeps a recorded winner when the result edit is refused, and retries only the edit', async () => {
    const row = open({ endsAt: now });
    enter(row, ['7', '8']);
    api.patch.mockRejectedValueOnce(apiError(RESTJSONErrorCodes.MissingPermissions, 403, 'PATCH'));
    await expect(sync(now)).rejects.toThrow();
    const winners = winnersOf();
    expect(read()).toMatchObject({
      status: 'ended',
      accessFailures: 1,
      nextSyncAt: now + giveaway.accessRetryMs,
    });

    await sync(now + giveaway.accessRetryMs);
    expect(winnersOf()).toEqual(winners);
    expect(read()).toMatchObject({ accessFailures: 0, nextSyncAt: null, announcedRound: 1 });
    expect(randomInt).toHaveBeenCalledTimes(1);
  });
});

describe('listeners and jobs', () => {
  it('takes a departed member out of the server’s open giveaways and recounts their cards', () => {
    const first = open();
    const second = open({ postedAt: now - 2 * minute });
    enter(first, ['7', '8']);
    enter(second, ['7']);
    const listener = Object.create(
      GiveawayMemberLeaveListener.prototype,
    ) as GiveawayMemberLeaveListener;
    vi.useFakeTimers({ now });
    listener.run({ guild: { id: '10' }, user: { id: '7' } } as never);

    expect(entrantPool(db, first).map((entry) => entry.userId)).toEqual(['8']);
    expect(countEntrants(db, second)).toBe(0);
    expect(read(1).nextSyncAt).toBe(now + giveaway.debounceMs);
    expect(read(2).nextSyncAt).toBe(now + giveaway.debounceMs);

    container.db = {} as never;
    expect(() => listener.run({ guild: { id: '10' }, user: { id: '8' } } as never)).not.toThrow();
    expect(container.logger.error).toHaveBeenCalledTimes(1);
  });

  it('abandons a giveaway when its post is deleted, single or in bulk', () => {
    const first = open();
    const second = open({ postedAt: now - 2 * minute });
    const listener = Object.create(GiveawayEventsListener.prototype) as GiveawayEventsListener;
    listener.run({
      t: GatewayDispatchEvents.MessageDelete,
      d: { id: first.messageId, channel_id: '20', guild_id: '10' },
    } as never);
    expect(read(1).status).toBe('deleted');
    expect(read(2).status).toBe('open');
    listener.run({
      t: GatewayDispatchEvents.MessageDeleteBulk,
      d: { ids: [second.messageId], channel_id: '20', guild_id: '10' },
    } as never);
    expect(read(2).status).toBe('deleted');
  });

  it('prunes the entries of giveaways that finished a retention period ago', async () => {
    const old = open({
      endsAt: now - giveaway.entryRetentionMs - minute,
      postedAt: now - 40 * day,
    });
    enterGiveaway(db, old, '7', 1, now - 35 * day);
    updateGiveaway(db, read(1), { status: 'ended', drawnAt: old.endsAt });
    const recent = open({ endsAt: now - day, postedAt: now - 2 * day });
    enterGiveaway(db, recent, '7', 1, now - 1.5 * day);
    updateGiveaway(db, read(2), { status: 'ended', drawnAt: recent.endsAt });

    const job = createGiveawayPruneJob();
    expect(job.everyMs).toBeLessThanOrEqual(day);
    expect(await job.run(api.client, now)).toBe(true);
    expect(countEntrants(db, old)).toBe(0);
    expect(countEntrants(db, recent)).toBe(1);
  });
});
