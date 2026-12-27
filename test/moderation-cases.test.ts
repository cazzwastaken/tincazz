import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { container } from '@sapphire/framework';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import { closeDatabase, type Db, openDatabase } from '../src/db/index.js';
import { purgeGuild } from '../src/features/guilds/purge.js';
import { showCase } from '../src/features/moderation/case-views.js';
import {
  auditReason,
  finishCase,
  getCase,
  listActiveWarnings,
  listCases,
  logCase,
  reserveCase,
  revokeWarning,
} from '../src/features/moderation/cases.js';
import { setLogChannel } from '../src/features/settings/store.js';
import { cardText } from './support/card.js';
import { testDatabase } from './support/db.js';
import { testEnv } from './support/env.js';

const input = {
  guildId: 'guild-a',
  interactionId: 'interaction-a',
  actorId: 'staff-a',
  targetId: 'member-a',
  action: 'ban',
  reason: 'Reported spam',
  createdAt: 1234,
} as const;

let db: Db;
beforeEach(() => {
  db = testDatabase();
});
afterEach(() => closeDatabase(db));

describe('moderation case history', () => {
  it('never reclaims an in-flight interaction after restart', () => {
    const directory = mkdtempSync(join(tmpdir(), 'tincazz-cases-'));
    const path = join(directory, 'database.sqlite');
    let persisted = openDatabase(path);
    try {
      const { entry } = reserveCase(persisted, input);
      closeDatabase(persisted);
      persisted = openDatabase(path);
      expect(reserveCase(persisted, input)).toEqual({ created: false, entry });
      expect(getCase(persisted, input.guildId, entry.id)?.status).toBe('pending');
      expect(finishCase(persisted, input.guildId, entry.id, 'unknown')?.status).toBe('unknown');
      expect(finishCase(persisted, input.guildId, entry.id, 'applied')).toBeUndefined();
      expect(reserveCase(persisted, input).entry.status).toBe('unknown');
    } finally {
      if (persisted.$client.open) closeDatabase(persisted);
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('paginates within one member and server, and purges only a departed server', () => {
    for (let i = 0; i < 12; i++) {
      reserveCase(db, { ...input, interactionId: `${i}`, status: 'applied' });
    }
    reserveCase(db, { ...input, targetId: 'other-member' });
    reserveCase(db, { ...input, guildId: 'guild-b' });
    const first = listCases(db, input.guildId, input.targetId);
    expect(first.map(({ id }) => id)).toEqual([12, 11, 10, 9, 8, 7, 6, 5, 4, 3]);
    expect(listCases(db, input.guildId, input.targetId, 3).map(({ id }) => id)).toEqual([2, 1]);
    purgeGuild(db, input.guildId);
    expect(getCase(db, input.guildId, 1)).toBeUndefined();
    expect(getCase(db, 'guild-b', 1)?.targetId).toBe(input.targetId);
  });

  it('keeps the warning and an attributable reversal without reversing it twice', () => {
    const warning = reserveCase(db, { ...input, action: 'warn', status: 'applied' }).entry;
    reserveCase(db, { ...input, guildId: 'guild-b', action: 'warn', status: 'applied' });
    expect(listActiveWarnings(db, input.guildId, input.targetId).map(({ id }) => id)).toEqual([1]);
    const reversal = {
      guildId: input.guildId,
      interactionId: 'request-to-revoke',
      actorId: 'staff-b',
      reason: 'Wrong member reported',
      relatedCaseId: warning.id,
      createdAt: 5678,
    };
    expect(revokeWarning(db, { ...reversal, guildId: 'guild-c' }).kind).toBe('not-found');
    const result = revokeWarning(db, reversal);
    expect(result).toMatchObject({
      kind: 'revoked',
      entry: { actorId: 'staff-b', relatedCaseId: 1 },
    });
    expect(revokeWarning(db, reversal).kind).toBe('duplicate');
    expect(revokeWarning(db, { ...reversal, interactionId: 'another-request' }).kind).toBe(
      'already-revoked',
    );
    expect(listActiveWarnings(db, input.guildId, input.targetId)).toEqual([]);
    expect(listActiveWarnings(db, 'guild-b', input.targetId).map(({ id }) => id)).toEqual([1]);
    expect(listCases(db, input.guildId, input.targetId).map(({ action }) => action)).toEqual([
      'revoke-warning',
      'warn',
    ]);
  });

  it('does not call a pending, failed or unconfirmed unban a lift', () => {
    const { entry } = reserveCase(db, { ...input, status: 'applied' });
    for (const [status, label] of [
      ['pending', 'in progress'],
      ['failed', 'failed'],
      ['unknown', 'unconfirmed'],
    ] as const) {
      const unban = reserveCase(db, {
        ...input,
        action: 'unban',
        interactionId: status,
        relatedCaseId: entry.id,
      }).entry;
      if (status !== 'pending') finishCase(db, input.guildId, unban.id, status);
      const text = cardText(showCase(db, entry));
      expect(text).not.toContain('Lifted by');
      expect(text).toContain(`Unban attempt:** case #${unban.id} (${label})`);
    }
    const applied = reserveCase(db, {
      ...input,
      action: 'unban',
      interactionId: 'applied',
      relatedCaseId: entry.id,
      status: 'applied',
    }).entry;
    expect(cardText(showCase(db, entry))).toContain(`Lifted by:** case #${applied.id}`);
  });

  it('routes the case number and its reason to the mod log channel', async () => {
    const client = createClient(testEnv);
    container.db = db;
    const send = vi.fn(async (payload: unknown) => payload);
    client.channels.cache.set('log', { isSendable: () => true, send } as never);
    setLogChannel(db, input.guildId, 'mod', 'log', 1000);
    setLogChannel(db, input.guildId, 'economy', 'log', 1000);
    const { entry } = reserveCase(db, { ...input, action: 'warn', status: 'applied' });

    await logCase(entry);

    expect(send).toHaveBeenCalledOnce();
    const card = JSON.stringify(send.mock.calls[0]?.[0]);
    expect(card).toContain('Case #1 · Warning');
    expect(card).toContain(`**Reason:** ${input.reason}`);
  });

  it('keeps a bounded Discord audit reason intact when the stored reason contains emoji', () => {
    const { entry } = reserveCase(db, input);
    const reason = auditReason({ ...entry, reason: `\ud800${'🙂'.repeat(200)}` });
    expect(reason).toMatch(/^Tincazz case #1 \(staff-a\): �(?:🙂)+$/u);
    expect(encodeURIComponent(reason).length).toBeLessThanOrEqual(512);
    expect(encodeURIComponent(`${reason}🙂`).length).toBeGreaterThan(512);
  });
});
