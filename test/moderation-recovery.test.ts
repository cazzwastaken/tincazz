import { container } from '@sapphire/framework';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { closeDatabase } from '../src/db/index.js';
import { logMod } from '../src/features/logs/index.js';
import { modLogCard } from '../src/features/logs/mod-cards.js';
import { getCase, reserveCase } from '../src/features/moderation/cases.js';
import {
  logRecoveredCases,
  recoverPendingCases,
  recoveryLimits,
} from '../src/features/moderation/recovery.js';
import { testDatabase } from './support/db.js';

vi.mock('../src/features/logs/index.js', () => ({ logMod: vi.fn(async () => undefined) }));

const base = {
  actorId: 'staff',
  targetId: 'member',
  action: 'kick',
  reason: 'private reason',
} as const;

function seed(guildId: string, interactionId: string, status?: 'applied') {
  return reserveCase(container.db, { ...base, guildId, interactionId, createdAt: 1, status }).entry;
}

beforeEach(() => {
  container.db = testDatabase();
  container.logger = { warn: vi.fn(), error: vi.fn() } as never;
  vi.mocked(logMod).mockClear();
});
afterEach(() => closeDatabase(container.db));

describe('pending case recovery at startup', () => {
  it('marks only pending cases unknown, in every server, and keeps the interaction reserved', () => {
    seed('a', 'i1');
    seed('a', 'i2', 'applied');
    seed('b', 'i3');
    const recovered = recoverPendingCases(container.db);
    expect(recovered.map(({ guildId, id, status }) => [guildId, id, status])).toEqual([
      ['a', 1, 'unknown'],
      ['b', 1, 'unknown'],
    ]);
    expect(getCase(container.db, 'a', 1)?.status).toBe('unknown');
    expect(getCase(container.db, 'a', 2)?.status).toBe('applied');
    expect(getCase(container.db, 'b', 1)?.status).toBe('unknown');
    // A replayed interaction still finds its case and is never written again.
    const replay = reserveCase(container.db, {
      ...base,
      guildId: 'a',
      interactionId: 'i1',
      createdAt: 2,
    });
    expect(replay).toMatchObject({ created: false, entry: { id: 1, status: 'unknown' } });
    expect(recoverPendingCases(container.db)).toEqual([]);
  });

  it('posts a card per case, capped per server, with one summary', async () => {
    const many = recoveryLimits.cardsPerGuild + 3;
    for (let i = 0; i < many; i++) seed('a', `a${i}`);
    seed('b', 'b0');
    await logRecoveredCases(recoverPendingCases(container.db), 0);
    const calls = vi.mocked(logMod).mock.calls;
    const forA = calls.filter(([guildId]) => guildId === 'a');
    const forB = calls.filter(([guildId]) => guildId === 'b');
    expect(forA).toHaveLength(recoveryLimits.cardsPerGuild + 1);
    expect(forB).toHaveLength(1);
    const text = (call: (typeof calls)[number] | undefined) =>
      JSON.stringify(call && modLogCard(call[1], 0));
    expect(text(forB[0])).toContain('Case #1');
    expect(text(forA[0])).toContain('restart or a failed save');
    expect(text(forA.at(-1))).toContain('3 more unconfirmed cases');
    expect(text(forA.at(-1))).toContain('#6, #7, #8');
    expect(text(forA.at(-1))).not.toContain('private reason');
  });

  it('keeps going when one server fails to log', async () => {
    seed('a', 'a0');
    seed('b', 'b0');
    vi.mocked(logMod).mockRejectedValueOnce(new Error('boom'));
    await logRecoveredCases(recoverPendingCases(container.db), 0);
    expect(vi.mocked(logMod).mock.calls.map(([guildId]) => guildId)).toEqual(['a', 'b']);
    expect(container.logger.warn).toHaveBeenCalledOnce();
  });
});
