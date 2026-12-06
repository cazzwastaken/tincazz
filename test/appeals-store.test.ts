import {
  ChannelType,
  ComponentType,
  type ContainerBuilder,
  PermissionFlagsBits,
  PermissionsBitField,
} from 'discord.js';
import fc from 'fast-check';
import { beforeEach, describe, expect, it } from 'vitest';
import { type Db, openDatabase } from '../src/db/index.js';
import {
  appealableCase,
  appealCard,
  appealLimits,
  appealProblem,
  appealReplies,
  appealsChannelId,
  appealsChannelProblem,
  attachAppealCard,
  claimAppeal,
  clearAppealsChannelEverywhere,
  countOpenAppeals,
  decideAppeal,
  decodeAppealId,
  encodeAppealId,
  getAppeal,
  refuseAppealCard,
  retryAppealCard,
  setAppealsChannel,
} from '../src/features/appeals/index.js';
import { finishCase, reserveCase } from '../src/features/moderation/cases.js';
import { plainText, staffText } from '../src/features/moderation/staff-text.js';

const guildId = '100000000000000001';
const staffId = '100000000000000002';
const userId = '100000000000000003';
const otherId = '100000000000000009';
const t0 = 1_800_000_000_000;
let db: Db;
let seq = 0;

function addCase(
  action: 'ban' | 'unban' | 'kick',
  status: 'pending' | 'applied' | 'failed' | 'unknown' = 'applied',
  target = userId,
) {
  const { entry } = reserveCase(db, {
    guildId,
    actorId: staffId,
    interactionId: `i${seq++}`,
    targetId: target,
    action,
    reason: 'Spam',
    createdAt: t0,
  });
  if (status !== 'pending') finishCase(db, guildId, entry.id, status);
  return { guildId, caseId: entry.id, interactionId: entry.interactionId };
}

const claim = (caseId: number, now = t0) =>
  claimAppeal(db, { guildId, caseId, userId, channelId: '70', text: 'Please let me back', now });

beforeEach(() => {
  db = openDatabase(':memory:');
  setAppealsChannel(db, guildId, '70', t0);
});

describe('appeal custom IDs', () => {
  it('round-trips old staff cards and rejects legacy number-only DMs', () => {
    for (const kind of ['accept', 'deny', 'deny-form'] as const) {
      const id = { kind, guildId, caseId: 42 };
      expect(decodeAppealId(encodeAppealId(id), kind)).toEqual(id);
    }
    expect(decodeAppealId(`ap:o:${guildId}:1`, 'open')).toBeUndefined();
    expect(decodeAppealId(`ap:f:${guildId}:1`, 'form')).toBeUndefined();
  });

  it('rejects anything else', () => {
    for (const bad of [
      '',
      'ap',
      `ap:o:${guildId}`,
      `ap:x:${guildId}:1`,
      `ap:o:${guildId}:0`,
      `ap:o:${guildId}:01`,
      `ap:o:123:1`,
      `ap:o:${guildId}:1:extra`,
      `mp:o:${guildId}:1`,
      `ap:__proto__:${guildId}:1`,
      `ap:o:${guildId}:1:escalate:${staffId}`,
      `ap:f:${guildId}:1:e`,
      `ap:d:${guildId}:1:tc-ap-short`,
    ]) {
      expect(decodeAppealId(bad), bad).toBeUndefined();
    }
  });

  it('fuzz: never throws, and only decodes what it encodes', () => {
    const snowflake = fc.bigInt({ min: 10n ** 16n, max: 2n ** 64n - 1n }).map(String);
    const caseId = fc.integer({ min: 1, max: 999_999_999 });
    const interaction = fc
      .tuple(snowflake, fc.boolean())
      .map(([id, escalated]) => (escalated ? `escalate:${id}` : id));
    fc.assert(
      fc.property(
        fc.constantFrom('open', 'form'),
        snowflake,
        caseId,
        interaction,
        (kind, g, c, interactionId) => {
          const id = { kind, guildId: g, caseId: c, interactionId } as const;
          const encoded = encodeAppealId(id);
          expect(encoded.length).toBeLessThanOrEqual(100);
          expect(decodeAppealId(encoded, kind)).toEqual(id);
          expect(decodeAppealId(encoded, 'accept')).toBeUndefined();
        },
      ),
    );
    fc.assert(
      fc.property(fc.string({ maxLength: 120 }), (raw) => {
        const decoded = decodeAppealId(raw);
        if (decoded) expect(encodeAppealId(decoded)).toBe(raw);
      }),
    );
    fc.assert(
      fc.property(
        fc.array(fc.oneof(fc.constantFrom('ap', 'o', 'a', guildId, '1', ''), fc.string()), {
          maxLength: 6,
        }),
        (parts) => {
          const raw = parts.join(':');
          const decoded = decodeAppealId(raw);
          if (decoded) expect(encodeAppealId(decoded)).toBe(raw);
        },
      ),
    );
  });
});

describe('the appeals channel setting', () => {
  it('sets, replaces and clears, and is cleared when its channel is deleted', () => {
    expect(appealsChannelId(db, guildId)).toBe('70');
    expect(setAppealsChannel(db, guildId, '71', t0)).toBe('70');
    expect(clearAppealsChannelEverywhere(db, '70', t0)).toEqual([]);
    expect(clearAppealsChannelEverywhere(db, '71', t0)).toEqual([guildId]);
    expect(appealsChannelId(db, guildId)).toBeUndefined();
  });
});

describe('which bans can be appealed', () => {
  it('only the target, of an applied or unconfirmed ban, while appeals are on', () => {
    const ban = addCase('ban');
    expect(appealableCase(db, ban, userId)).toMatchObject({ entry: { id: ban.caseId } });
    expect(appealableCase(db, ban, otherId)).toEqual({ why: appealReplies.notYours });
    expect(appealableCase(db, { ...ban, caseId: 99 }, userId)).toEqual({
      why: appealReplies.notAppealable,
    });
    const kick = addCase('kick');
    expect(appealableCase(db, kick, userId)).toEqual({
      why: appealReplies.notAppealable,
    });
    expect(appealableCase(db, addCase('ban', 'pending'), userId)).toEqual({
      why: appealReplies.pending,
    });
    expect(appealableCase(db, addCase('ban', 'failed'), userId)).toEqual({
      why: appealReplies.failed,
    });
    expect('entry' in appealableCase(db, addCase('ban', 'unknown'), userId)).toBe(true);
    setAppealsChannel(db, guildId, undefined, t0);
    expect(appealableCase(db, ban, userId)).toEqual({ why: appealReplies.off });
  });

  it('not a ban that a later unban lifted, so an old button cannot lift a new ban', () => {
    const first = addCase('ban');
    addCase('unban', 'failed');
    expect('entry' in appealableCase(db, first, userId)).toBe(true);
    // Another user's unban changes nothing.
    addCase('unban', 'applied', otherId);
    expect('entry' in appealableCase(db, first, userId)).toBe(true);
    addCase('unban', 'unknown');
    addCase('unban', 'pending');
    expect('entry' in appealableCase(db, first, userId)).toBe(true);
    addCase('unban', 'applied');
    const second = addCase('ban');
    expect(appealableCase(db, first, userId)).toEqual({ why: appealReplies.lifted });
    expect(appealableCase(db, second, userId)).toMatchObject({ entry: { id: second.caseId } });
  });

  it('keeps a ban appealable when only its expiry changed', () => {
    const ban = addCase('ban');
    addCase('ban');
    expect(appealableCase(db, ban, userId)).toMatchObject({ entry: { id: ban.caseId } });
  });
});

describe('appeal claims and decisions', () => {
  it('allows one appeal per ban case', () => {
    const ban = addCase('ban');
    const pending = claim(ban.caseId);
    if (!pending) throw new Error('Could not claim appeal');
    expect(claim(ban.caseId)).toBeUndefined();
    expect(appealProblem(db, ban, userId, t0)).toEqual({ why: appealReplies.posting });
    expect(attachAppealCard(db, pending, 'm1')).toBe(true);
    expect(getAppeal(db, guildId, ban.caseId)).toMatchObject({ channelId: '70', messageId: 'm1' });
    expect(countOpenAppeals(db, guildId)).toBe(1);
  });

  it('won’t attach or delete a stale attempt after recovery starts a new one', () => {
    const ban = addCase('ban');
    const first = claim(ban.caseId);
    if (!first) throw new Error('Could not claim appeal');
    const later = t0 + appealLimits.abandonedClaimMs + 1;
    const next = retryAppealCard(db, first, '71', later);
    if (!next) throw new Error('Could not claim replacement');
    expect(attachAppealCard(db, first, 'old-card')).toBe(false);
    refuseAppealCard(db, first, true);
    expect(attachAppealCard(db, next, 'new-card')).toBe(true);
    expect(getAppeal(db, guildId, ban.caseId)).toMatchObject({
      channelId: '71',
      messageId: 'new-card',
      createdAt: t0,
      text: first.text,
    });
  });

  it('records only the first decision', () => {
    const ban = addCase('ban');
    const { caseId } = ban;
    claim(caseId);
    const first = decideAppeal(db, guildId, caseId, {
      status: 'denied',
      actorId: staffId,
      reason: 'No',
      now: t0 + 1,
    });
    expect(first).toMatchObject({ status: 'denied', decidedBy: staffId, decisionReason: 'No' });
    expect(
      decideAppeal(db, guildId, caseId, { status: 'accepted', actorId: otherId, now: t0 + 2 }),
    ).toBeUndefined();
    expect(getAppeal(db, guildId, caseId)?.status).toBe('denied');
    expect(countOpenAppeals(db, guildId)).toBe(0);
    expect(appealProblem(db, ban, userId, t0)).toEqual({ why: appealReplies.decided });
  });
});

describe('appeal text', () => {
  it('drops invisible characters and collapses whitespace', () => {
    expect(plainText('  a​b‮c\t\td \r\n\r\n\r\n\r\ne  ', 100)).toBe('abc d\n\ne');
    expect(plainText('😀😀😀', 2)).toBe('😀😀');
  });

  it('fuzz: bounded, trimmed, and free of control and invisible characters', () => {
    fc.assert(
      fc.property(fc.string({ unit: 'grapheme', maxLength: 300 }), fc.nat(200), (raw, max) => {
        const text = plainText(raw, max);
        expect(Array.from(text).length).toBeLessThanOrEqual(max);
        expect(text).toBe(text.trim());
        expect(text).not.toMatch(/[^\P{Cc}\n]|\p{Bidi_Control}|[\u200B-\u200F\u2028\u2029]/u);
        expect(text).not.toMatch(/\n{3}/u);
        expect(plainText(text, max)).toBe(text);
      }),
    );
    expect(appealLimits.textMin).toBeLessThan(appealLimits.textMax);
  });
});

describe('the appeals channel check', () => {
  const me = {} as never;
  const everyone = {} as never;
  const channel = (everyoneCanView: boolean | null, bot = PermissionsBitField.All) => ({
    id: '70',
    type: ChannelType.GuildText,
    permissionsFor: (who: unknown) =>
      who === everyone
        ? everyoneCanView === null
          ? null
          : new PermissionsBitField(everyoneCanView ? PermissionFlagsBits.ViewChannel : 0n)
        : new PermissionsBitField(bot),
  });

  it('refuses a channel everyone can read, or might', () => {
    expect(appealsChannelProblem(channel(true), me, everyone)).toContain('Everyone can read');
    expect(appealsChannelProblem(channel(null), me, everyone)).toContain('Everyone can read');
    expect(appealsChannelProblem(channel(false), me, everyone)).toBeUndefined();
  });

  it('needs View Channel, Send Messages and Read Message History in a text channel', () => {
    expect(
      appealsChannelProblem(
        channel(false, PermissionFlagsBits.ViewChannel | PermissionFlagsBits.SendMessages),
        me,
        everyone,
      ),
    ).toContain('Read Message History');
    expect(
      appealsChannelProblem({ ...channel(false), type: ChannelType.GuildVoice }, me, everyone),
    ).toContain('text or announcement');
  });
});

describe('the appeal card', () => {
  const texts = (card: ContainerBuilder) =>
    card
      .toJSON()
      .components.filter((component) => component.type === ComponentType.TextDisplay)
      .map((component) => component.content);

  it('stays within Discord’s text limit whatever the appeal and reasons hold', () => {
    const ban = {
      guildId,
      id: 1,
      interactionId: 'i',
      actorId: staffId,
      targetId: userId,
      action: 'ban' as const,
      reason: '*'.repeat(500),
      status: 'applied' as const,
      relatedCaseId: null,
      createdAt: t0,
      expiresAt: t0 + 1,
      importChannelId: null,
    };
    const appeal = {
      guildId,
      caseId: 1,
      userId,
      text: plainText('*\n\n'.repeat(400), appealLimits.textMax),
      status: 'open' as const,
      channelId: '70',
      messageId: 'm',
      publishToken: null,
      publishAttemptAt: null,
      createdAt: t0,
      decidedBy: null,
      decidedAt: null,
      decisionReason: null,
      unbanCaseId: null,
      userNotified: null,
    };
    const decided = {
      ...appeal,
      text: plainText('\\\n'.repeat(appealLimits.textMax / 2), appealLimits.textMax),
      status: 'denied' as const,
      decidedBy: staffId,
      decidedAt: t0,
      decisionReason: '_'.repeat(appealLimits.denyReasonMax),
      userNotified: false,
    };
    expect(texts(appealCard(appeal, ban)).join('').length).toBeLessThanOrEqual(4000);
    // The appeal is clipped without cutting the decision or the ban details.
    const displays = texts(appealCard(decided, ban));
    expect(displays.join('').length).toBeLessThanOrEqual(4000);
    const [details, decision] = displays;
    expect(details).toContain(`**User:** <@${userId}> (${userId})`);
    expect(details).toContain(`by <@${staffId}>, until`);
    expect(details).toContain(`**Ban reason:** ${staffText(ban.reason)}\n`);
    expect(details).toMatch(/…$/u);
    expect(decision).toContain(`### ❌ Denied by <@${staffId}> (${staffId})`);
    expect(decision).toContain(`**Reason:** ${staffText(decided.decisionReason)}`);
    expect(decision).toContain("I couldn't DM the user the decision.");

    // A long stored value with an emoji at the cut must still serialize as valid Unicode.
    for (const prefix of ['', 'a']) {
      const text = `${prefix}${'😀'.repeat(appealLimits.textMax - prefix.length)}`;
      const clipped = texts(appealCard({ ...decided, text }, ban));
      expect(clipped.join('').length).toBeLessThanOrEqual(4000);
      expect(clipped[0]).toMatch(/😀…$/u);
      expect(clipped[0]).not.toMatch(/[\uD800-\uDFFF]/u);
    }
    // A short appeal is shown whole.
    const short = texts(appealCard({ ...appeal, text: 'Sorry about that.' }, ban)).join('\n');
    expect(short).toContain('> Sorry about that.');
    expect(short).not.toContain('…');
  });
});
