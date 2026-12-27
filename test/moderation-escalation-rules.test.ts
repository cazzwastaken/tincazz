import * as fc from 'fast-check';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../src/db/index.js';
import { moderationDurationHints, moderationDurations } from '../src/features/duration/index.js';
import {
  escalationLimits,
  escalationRule,
  escalationRules,
  escalationRuleText,
  parseEscalationRule,
  removeEscalationRule,
  setEscalationRule,
} from '../src/features/moderation/escalation-rules.js';
import { testDatabase } from './support/db.js';

const day = 86_400_000;
const guildId = '100000000000000001';
let db: Db;

beforeEach(() => {
  db = testDatabase();
});

describe('parseEscalationRule', () => {
  it('reads the three actions and their durations', () => {
    expect(parseEscalationRule({ warnings: 3, action: 'timeout', duration: '1d' })).toEqual({
      warnings: 3,
      action: 'timeout',
      durationMs: day,
    });
    expect(parseEscalationRule({ warnings: 5, action: 'kick', duration: null })).toEqual({
      warnings: 5,
      action: 'kick',
      durationMs: null,
    });
    expect(parseEscalationRule({ warnings: 7, action: 'ban', duration: null })).toEqual({
      warnings: 7,
      action: 'ban',
      durationMs: null,
    });
    expect(parseEscalationRule({ warnings: 7, action: 'ban', duration: '2w' })).toEqual({
      warnings: 7,
      action: 'ban',
      durationMs: 14 * day,
    });
  });

  it('needs a timeout duration within 28 days and refuses one for a kick', () => {
    expect(parseEscalationRule({ warnings: 3, action: 'timeout', duration: null })).toContain(
      'A timeout needs a duration.',
    );
    expect(parseEscalationRule({ warnings: 3, action: 'timeout', duration: '29d' })).toBe(
      moderationDurationHints.timeout,
    );
    expect(parseEscalationRule({ warnings: 3, action: 'kick', duration: '1d' })).toBe(
      'A kick takes no duration.',
    );
    expect(parseEscalationRule({ warnings: 3, action: 'ban', duration: '366d' })).toBe(
      moderationDurationHints.ban,
    );
  });

  it('keeps the warning count in range', () => {
    for (const warnings of [0, 21, 2.5, Number.NaN]) {
      expect(parseEscalationRule({ warnings, action: 'kick', duration: null })).toBe(
        'Choose a warning count from 1 to 20.',
      );
    }
    expect(parseEscalationRule({ warnings: 3, action: 'mute', duration: null })).toBe(
      'Choose timeout, kick or ban.',
    );
  });

  it('accepts exactly the valid inputs, and any accepted rule is within the limits', async () => {
    await fc.assert(
      fc.property(
        fc.oneof(fc.integer({ min: -5, max: 30 }), fc.double()),
        fc.oneof(fc.constantFrom('timeout', 'kick', 'ban'), fc.string()),
        fc.option(fc.oneof(fc.string(), fc.stringMatching(/^\d{1,4}[smhdw]$/)), { nil: null }),
        (warnings, action, duration) => {
          const result = parseEscalationRule({ warnings, action, duration });
          if (typeof result === 'string') return;
          expect(Number.isInteger(result.warnings)).toBe(true);
          expect(result.warnings).toBeGreaterThanOrEqual(escalationLimits.minWarnings);
          expect(result.warnings).toBeLessThanOrEqual(escalationLimits.maxWarnings);
          expect(['timeout', 'kick', 'ban']).toContain(result.action);
          if (result.action === 'kick') {
            expect(duration).toBeNull();
            expect(result.durationMs).toBeNull();
          }
          if (result.action === 'timeout') {
            expect(result.durationMs).not.toBeNull();
            expect(result.durationMs).toBeLessThanOrEqual(moderationDurations.timeout.maxMs);
          }
          if (result.durationMs !== null) {
            expect(result.durationMs).toBeGreaterThanOrEqual(moderationDurations.ban.minMs);
            expect(result.durationMs).toBeLessThanOrEqual(moderationDurations.ban.maxMs);
          }
        },
      ),
    );
  });

  it('never throws on arbitrary input', async () => {
    await fc.assert(
      fc.property(
        fc.anything(),
        fc.string(),
        fc.option(fc.string(), { nil: null }),
        (warnings, action, duration) => {
          const result = parseEscalationRule({ warnings: warnings as number, action, duration });
          expect(['string', 'object']).toContain(typeof result);
        },
      ),
    );
  });
});

describe('escalation rule store', () => {
  it('adds, replaces, refuses a no-op and removes one rule per warning count', () => {
    const now = 1;
    expect(
      setEscalationRule(db, guildId, { warnings: 3, action: 'timeout', durationMs: day }, now),
    ).toEqual({ kind: 'added' });
    expect(
      setEscalationRule(db, guildId, { warnings: 3, action: 'timeout', durationMs: day }, now),
    ).toEqual({ kind: 'unchanged' });
    expect(
      setEscalationRule(db, guildId, { warnings: 3, action: 'kick', durationMs: null }, now),
    ).toEqual({
      kind: 'replaced',
      previous: { warnings: 3, action: 'timeout', durationMs: day },
    });
    setEscalationRule(db, guildId, { warnings: 2, action: 'ban', durationMs: null }, now);
    setEscalationRule(db, 'other', { warnings: 4, action: 'ban', durationMs: null }, now);
    expect(escalationRules(db, guildId).map(escalationRuleText)).toEqual([
      '2 warnings: permanent ban',
      '3 warnings: kick',
    ]);
    expect(removeEscalationRule(db, guildId, 3)).toEqual({
      warnings: 3,
      action: 'kick',
      durationMs: null,
    });
    expect(removeEscalationRule(db, guildId, 3)).toBeUndefined();
    expect(escalationRule(db, guildId, 3)).toBeUndefined();
    expect(escalationRules(db, 'other')).toHaveLength(1);
  });

  it('caps the number of rules, but still lets a rule be replaced at the cap', () => {
    for (let i = 0; i < escalationLimits.maxRules; i++) {
      const rule = { warnings: 2 + i, action: 'kick' as const, durationMs: null };
      expect(setEscalationRule(db, guildId, rule, 1).kind).toBe('added');
    }
    expect(
      setEscalationRule(db, guildId, { warnings: 20, action: 'kick', durationMs: null }, 1),
    ).toEqual({ kind: 'full' });
    expect(
      setEscalationRule(db, guildId, { warnings: 2, action: 'ban', durationMs: null }, 1).kind,
    ).toBe('replaced');
  });

  it('describes each kind of rule', () => {
    expect(escalationRuleText({ warnings: 3, action: 'timeout', durationMs: day })).toBe(
      '3 warnings: timeout for 1 day',
    );
    expect(escalationRuleText({ warnings: 4, action: 'ban', durationMs: 14 * day })).toBe(
      '4 warnings: ban for 2 weeks',
    );
  });
});
