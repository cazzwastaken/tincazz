import { AuditLogEvent } from 'discord.js';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  antinukeLimits,
  forgetNukeActor,
  type NukeAction,
  type NukeTracker,
  nukeActionOf,
  recentNukeActions,
  recordNukeAction,
  sweepNukeTracker,
} from '../src/features/antinuke/index.js';

const W = 60_000;
let next = 0;
function record(
  tracker: NukeTracker,
  at: number,
  {
    actorId = 'a',
    guildId = 'g',
    action = 'ban' as NukeAction,
    id = String(++next),
    threshold = 5,
  } = {},
) {
  return recordNukeAction(tracker, { guildId, actorId, id, at, action, threshold, windowMs: W });
}

describe('what an actor has left', () => {
  const recent = (tracker: NukeTracker, now: number) =>
    recentNukeActions(tracker, { guildId: 'g', actorId: 'a', now, windowMs: W });

  it('leaves nothing in the quiet window after a response', () => {
    const tracker: NukeTracker = new Map();
    for (let i = 0; i < 5; i++) record(tracker, i);
    expect(recent(tracker, 5)).toBe(Number.POSITIVE_INFINITY);
    expect(recent(tracker, 4 + W)).toBe(0);
  });

  it('is exact: that many more actions never respond, and one more always does', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 2, max: 20 }),
        fc.array(fc.integer({ min: 0, max: W }), { maxLength: 40 }),
        fc.integer({ min: 0, max: W }),
        (threshold, gaps, wait) => {
          const tracker: NukeTracker = new Map();
          let at = 1;
          for (const gap of gaps) {
            at += gap;
            record(tracker, at, { threshold });
          }
          at += wait;
          const left = threshold - 1 - recent(tracker, at);
          if (left < 0) return;
          for (let i = 0; i < left; i++) expect(record(tracker, at, { threshold })).toBeUndefined();
          expect(record(tracker, at, { threshold })).toBeDefined();
        },
      ),
    );
  });
});

describe('which audit entries count', () => {
  it('counts bans, kicks, member prunes, channel deletes and role deletes only', () => {
    expect(nukeActionOf(AuditLogEvent.MemberBanAdd)).toBe('ban');
    expect(nukeActionOf(AuditLogEvent.MemberKick)).toBe('kick');
    expect(nukeActionOf(AuditLogEvent.MemberPrune)).toBe('prune');
    expect(nukeActionOf(AuditLogEvent.ChannelDelete)).toBe('channel-delete');
    expect(nukeActionOf(AuditLogEvent.RoleDelete)).toBe('role-delete');
    for (const other of [
      AuditLogEvent.MemberBanRemove,
      AuditLogEvent.MemberUpdate,
      AuditLogEvent.MemberRoleUpdate,
      AuditLogEvent.ChannelCreate,
      AuditLogEvent.ChannelUpdate,
      AuditLogEvent.RoleCreate,
      AuditLogEvent.MessageDelete,
      AuditLogEvent.MessageBulkDelete,
      AuditLogEvent.ThreadDelete,
      AuditLogEvent.WebhookDelete,
    ]) {
      expect(nukeActionOf(other)).toBeUndefined();
    }
  });
});

describe('the sliding window', () => {
  it('responds at the threshold, once per window, with the counts', () => {
    const tracker: NukeTracker = new Map();
    for (let i = 0; i < 4; i++) expect(record(tracker, i * 1000)).toBeUndefined();
    const summary = record(tracker, 4000, { action: 'channel-delete' });
    expect(summary).toEqual({
      counts: { ban: 4, 'channel-delete': 1 },
      total: 5,
      firstAt: 0,
      lastAt: 4000,
    });
    // More in the same window: no second response.
    for (let i = 5; i < 20; i++) expect(record(tracker, i * 1000)).toBeUndefined();
    // After the window, a new burst responds again.
    for (let i = 0; i < 4; i++) expect(record(tracker, 64_000 + i)).toBeUndefined();
    expect(record(tracker, 64_010)?.total).toBe(5);
  });

  it('does not respond one below the threshold, or when spread over more than the window', () => {
    const tracker: NukeTracker = new Map();
    for (let i = 0; i < 4; i++) expect(record(tracker, i)).toBeUndefined();
    const spread: NukeTracker = new Map();
    // Five actions, each 15 seconds apart: never five within 60 seconds.
    for (let i = 0; i < 10; i++) expect(record(spread, i * 15_000)).toBeUndefined();
  });

  it('uses the time of each action, not when it arrived', () => {
    const tracker: NukeTracker = new Map();
    // Delivered together, but recorded by Discord 20 seconds apart.
    for (let i = 0; i < 6; i++) expect(record(tracker, i * 20_000)).toBeUndefined();
    // Out of order: a late entry still lands in its own window.
    const late: NukeTracker = new Map();
    for (const at of [10_000, 30_000, 20_000, 40_000]) expect(record(late, at)).toBeUndefined();
    expect(record(late, 5_000)?.total).toBe(5);
  });

  it('counts a late burst in its own window after a newer unrelated action by the same actor', () => {
    const tracker: NukeTracker = new Map();
    for (const at of [0, 10_000, 40_000, 45_000, 80_000]) {
      expect(record(tracker, at)).toBeUndefined();
    }
    expect(record(tracker, 20_000)).toEqual({
      counts: { ban: 5 },
      total: 5,
      firstAt: 0,
      lastAt: 45_000,
    });
  });

  it('does not count across the larger retention horizon or rebuild expired history from late arrivals', () => {
    const tracker: NukeTracker = new Map();
    for (const at of [0, 20_000, 40_000, 100_000, 80_000, 60_000]) {
      expect(record(tracker, at)).toBeUndefined();
    }
    expect(record(tracker, 3 * W, { threshold: 2 })).toBeUndefined();
    expect(record(tracker, 1, { threshold: 2 })).toBeUndefined();
    expect(record(tracker, 2, { threshold: 2 })).toBeUndefined();
  });

  it('counts each ID once', () => {
    const tracker: NukeTracker = new Map();
    for (let i = 0; i < 10; i++) expect(record(tracker, i, { id: 'same' })).toBeUndefined();
  });

  it('keeps people and servers apart', () => {
    const tracker: NukeTracker = new Map();
    for (let i = 0; i < 4; i++) {
      expect(record(tracker, i, { actorId: 'a' })).toBeUndefined();
      expect(record(tracker, i, { actorId: 'b' })).toBeUndefined();
      expect(record(tracker, i, { guildId: 'other' })).toBeUndefined();
    }
  });

  it('starts over for a restored person, and forgets quiet servers', () => {
    const tracker: NukeTracker = new Map();
    for (let i = 0; i < 4; i++) record(tracker, i);
    forgetNukeActor(tracker, 'g', 'a');
    expect(record(tracker, 10)).toBeUndefined();
    sweepNukeTracker(tracker, 10 * W, W);
    expect(tracker.size).toBe(0);
  });

  it('bounds its memory', () => {
    const tracker: NukeTracker = new Map();
    for (let i = 0; i < antinukeLimits.maxActorsPerGuild + 50; i++) {
      record(tracker, 0, { actorId: `a${i}` });
    }
    expect(tracker.get('g')?.actors.size).toBe(antinukeLimits.maxActorsPerGuild);
    for (let i = 0; i < antinukeLimits.maxSeenPerGuild + 50; i++)
      record(tracker, 1, { actorId: 'x' });
    expect(tracker.get('g')?.seen.size).toBeLessThanOrEqual(antinukeLimits.maxSeenPerGuild + 1);
  });

  it('matches a simple model for actions arriving in order', async () => {
    await fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 0, max: 30_000 }), { maxLength: 60 }),
        fc.integer({ min: 2, max: 8 }),
        (gaps, threshold) => {
          const tracker: NukeTracker = new Map();
          // The model: actions since the last response, and no response before `quiet`.
          let since: number[] = [];
          let quiet = 0;
          let at = 0;
          for (const [i, gap] of gaps.entries()) {
            at += gap;
            let expected = false;
            if (at >= quiet) {
              since.push(at);
              const inWindow = since.filter((t) => t > at - W).length;
              if (inWindow >= threshold) {
                expected = true;
                since = [];
                quiet = at + W;
              }
            }
            const got = recordNukeAction(tracker, {
              guildId: 'g',
              actorId: 'a',
              id: String(i),
              at,
              action: 'kick',
              threshold,
              windowMs: W,
            });
            if ((got !== undefined) !== expected) return false;
          }
          return true;
        },
      ),
    );
  });
});
