import {
  ChannelType,
  ComponentType,
  type ContainerBuilder,
  PermissionFlagsBits,
  PermissionsBitField,
} from 'discord.js';
import * as fc from 'fast-check';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../src/db/index.js';
import {
  appealCard,
  appealCaseLines,
  appealLimits,
  appealProblem,
  appealReplies,
  appealStatusText,
  appealsChannelId,
  appealsChannelProblem,
  appealsPingRoleId,
  attachAppealCard,
  claimAppeal,
  clearAppealsChannelEverywhere,
  clearAppealsPingRoleIf,
  countOpenAppeals,
  decideAppeal,
  decodeAppealId,
  encodeAppealId,
  getAppeal,
  isLiftedAppeal,
  liftingUnbanId,
  markAppealLifted,
  markAppealsLifted,
  refuseAppealCard,
  retryAppealCard,
  setAppealsChannel,
} from '../src/features/appeals/index.js';
import { finishCase, reserveCase } from '../src/features/moderation/cases.js';
import { plainText, staffText } from '../src/features/moderation/staff-text.js';
import { markdownName } from '../src/features/ui/names.js';
import { testDatabase } from './support/db.js';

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
  db = testDatabase();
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

  it('round-trips the History button, which names the banned user', async () => {
    const snowflake = fc.bigInt({ min: 10n ** 16n, max: 2n ** 64n - 1n }).map(String);
    await fc.assert(
      fc.property(snowflake, fc.integer({ min: 1, max: 999_999_999 }), snowflake, (g, c, u) => {
        const id = { kind: 'history', guildId: g, caseId: c, userId: u } as const;
        const encoded = encodeAppealId(id);
        expect(encoded.length).toBeLessThanOrEqual(100);
        expect(decodeAppealId(encoded, 'history')).toEqual(id);
        expect(decodeAppealId(encoded, 'accept', 'deny', 'open', 'form')).toBeUndefined();
      }),
    );
    for (const bad of [
      `ap:h:${guildId}:1`,
      `ap:h:${guildId}:1:abc`,
      `ap:h:${guildId}:1:${userId}:x`,
      `ap:h:${guildId}:1:e${userId}`,
    ]) {
      expect(decodeAppealId(bad, 'history'), bad).toBeUndefined();
    }
  });

  it('fuzz: never throws, and only decodes what it encodes', async () => {
    const snowflake = fc.bigInt({ min: 10n ** 16n, max: 2n ** 64n - 1n }).map(String);
    const caseId = fc.integer({ min: 1, max: 999_999_999 });
    const interaction = fc
      .tuple(snowflake, fc.boolean())
      .map(([id, escalated]) => (escalated ? `escalate:${id}` : id));
    await fc.assert(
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
    await fc.assert(
      fc.property(fc.string({ maxLength: 120 }), (raw) => {
        const decoded = decodeAppealId(raw);
        if (decoded) expect(encodeAppealId(decoded)).toBe(raw);
      }),
    );
    await fc.assert(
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

describe('the appeals ping role', () => {
  it('goes with the channel, and is cleared with it or when its role is deleted', () => {
    setAppealsChannel(db, guildId, '70', t0, '555');
    expect(appealsPingRoleId(db, guildId)).toBe('555');
    expect(clearAppealsPingRoleIf(db, guildId, '556', t0)).toBe(false);
    expect(clearAppealsPingRoleIf(db, guildId, '555', t0)).toBe(true);
    expect(appealsPingRoleId(db, guildId)).toBeUndefined();
    setAppealsChannel(db, guildId, '70', t0, '555');
    setAppealsChannel(db, guildId, '71', t0);
    expect(appealsPingRoleId(db, guildId)).toBeUndefined();
    setAppealsChannel(db, guildId, '71', t0, '555');
    clearAppealsChannelEverywhere(db, '71', t0);
    expect(appealsPingRoleId(db, guildId)).toBeUndefined();
  });
});

describe('appeals of a lifted ban', () => {
  it('closes the open appeals of earlier bans, naming the unban, and nothing else', () => {
    const first = addCase('ban');
    claim(first.caseId);
    const unban = addCase('unban');
    const later = addCase('ban');
    claim(later.caseId);
    const other = addCase('ban', 'applied', otherId);
    claimAppeal(db, {
      guildId,
      caseId: other.caseId,
      userId: otherId,
      channelId: '71',
      text: 'Please let me back',
      now: t0,
    });
    expect(countOpenAppeals(db, guildId, '70')).toBe(2);
    expect(countOpenAppeals(db, guildId, '71')).toBe(1);
    expect(liftingUnbanId(db, guildId, userId, first.caseId)).toBe(unban.caseId);
    expect(liftingUnbanId(db, guildId, userId, later.caseId)).toBeUndefined();

    const closed = markAppealsLifted(db, guildId, userId, {
      unbanCaseId: unban.caseId,
      now: t0 + 5,
    });
    expect(closed).toMatchObject([
      {
        caseId: first.caseId,
        status: 'accepted',
        decidedBy: null,
        decidedAt: t0 + 5,
        unbanCaseId: unban.caseId,
      },
    ]);
    expect(closed.every(isLiftedAppeal)).toBe(true);
    // The user's button then says how it ended.
    expect(appealProblem(db, first, userId, t0)).toMatchObject({
      why: expect.stringContaining('This ban was lifted'),
      closed: { caseId: first.caseId },
    });
    // Discord says they are no longer banned: every open appeal of theirs closes.
    expect(markAppealsLifted(db, guildId, userId, { now: t0 + 6 })).toMatchObject([
      { caseId: later.caseId, unbanCaseId: null },
    ]);
    expect(getAppeal(db, guildId, other.caseId)?.status).toBe('open');
    // One appeal closes only while it is open, and then can't be decided.
    expect(markAppealLifted(db, guildId, other.caseId, { now: t0 })).toMatchObject({
      status: 'accepted',
      decidedBy: null,
    });
    expect(markAppealLifted(db, guildId, other.caseId, { now: t0 })).toBeUndefined();
    expect(
      decideAppeal(db, guildId, other.caseId, { status: 'denied', actorId: staffId, now: t0 }),
    ).toBeUndefined();
  });
});

describe('which bans can be appealed', () => {
  it('only the target, of an applied or unconfirmed ban, while appeals are on', () => {
    const ban = addCase('ban');
    expect(appealProblem(db, ban, userId, t0)).toMatchObject({ entry: { id: ban.caseId } });
    expect(appealProblem(db, ban, otherId, t0)).toEqual({ why: appealReplies.notYours });
    expect(appealProblem(db, { ...ban, caseId: 99 }, userId, t0)).toEqual({
      why: appealReplies.notAppealable,
    });
    const kick = addCase('kick');
    expect(appealProblem(db, kick, userId, t0)).toEqual({
      why: appealReplies.notAppealable,
    });
    expect(appealProblem(db, addCase('ban', 'pending'), userId, t0)).toEqual({
      why: appealReplies.pending,
    });
    expect(appealProblem(db, addCase('ban', 'failed'), userId, t0)).toEqual({
      why: appealReplies.failed,
    });
    expect('entry' in appealProblem(db, addCase('ban', 'unknown'), userId, t0)).toBe(true);
    setAppealsChannel(db, guildId, undefined, t0);
    expect(appealProblem(db, ban, userId, t0)).toEqual({ why: appealReplies.off });
  });

  it('not a ban that a later unban lifted, so an old button cannot lift a new ban', () => {
    const first = addCase('ban');
    addCase('unban', 'failed');
    expect('entry' in appealProblem(db, first, userId, t0)).toBe(true);
    // Another user's unban changes nothing.
    addCase('unban', 'applied', otherId);
    expect('entry' in appealProblem(db, first, userId, t0)).toBe(true);
    addCase('unban', 'unknown');
    addCase('unban', 'pending');
    expect('entry' in appealProblem(db, first, userId, t0)).toBe(true);
    addCase('unban', 'applied');
    const second = addCase('ban');
    expect(appealProblem(db, first, userId, t0)).toEqual({ why: appealReplies.lifted });
    expect(appealProblem(db, second, userId, t0)).toMatchObject({ entry: { id: second.caseId } });
  });

  it('keeps a ban appealable when only its expiry changed', () => {
    const ban = addCase('ban');
    addCase('ban');
    expect(appealProblem(db, ban, userId, t0)).toMatchObject({ entry: { id: ban.caseId } });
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
    expect(appealProblem(db, ban, userId, t0)).toMatchObject({
      why: expect.stringContaining('Your appeal of this ban was denied'),
      closed: { status: 'denied' },
    });
  });
});

describe('appeal text', () => {
  it('drops invisible characters and collapses whitespace', () => {
    expect(plainText('  a​b‮c\t\td \r\n\r\n\r\n\r\ne  ', 100)).toBe('abc d\n\ne');
    expect(plainText('😀😀😀', 2)).toBe('😀😀');
  });

  it('fuzz: bounded, trimmed, and free of control and invisible characters', async () => {
    await fc.assert(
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

  it('stays within Discord’s text limit whatever the appeal and reasons hold', () => {
    const decided = {
      ...appeal,
      // Every backtick takes two characters in the code block, so this one must be cut.
      text: '`'.repeat(appealLimits.textMax),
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
    expect(details).toMatch(/…\n```$/u);
    expect(decision).toContain(`### ❌ Denied by <@${staffId}> (${staffId})`);
    expect(decision).toContain(`**Reason:** ${staffText(decided.decisionReason)}`);
    expect(decision).toContain("I couldn't DM the user the decision.");

    // A long stored value with an emoji at the cut must still serialize as valid Unicode.
    for (const prefix of ['', 'a']) {
      const text = `${prefix}${'😀'.repeat(appealLimits.textMax - prefix.length)}`;
      const clipped = texts(appealCard({ ...decided, text }, ban));
      expect(clipped.join('').length).toBeLessThanOrEqual(4000);
      expect(clipped[0]).toMatch(/😀…\n```$/u);
      expect(clipped[0]).not.toMatch(/[\uD800-\uDFFF]/u);
    }
    // A short appeal is shown whole.
    const short = texts(appealCard({ ...appeal, text: 'Sorry about that.' }, ban)).join('\n');
    expect(short).toContain('```\nSorry about that.\n```');
    expect(short).not.toContain('…');
  });

  it('fuzz: keeps the appeal inside its code block, whatever it holds', async () => {
    const unit = fc.constantFrom('`', 'a', '\n', '😀', '*', '<@&1>', '## ');
    await fc.assert(
      fc.property(fc.string({ unit, maxLength: 2500 }), (raw) => {
        const text = plainText(raw, appealLimits.textMax);
        const displays = texts(appealCard({ ...appeal, text }, ban));
        expect(displays.join('').length).toBeLessThanOrEqual(4000);
        const details = displays[0] ?? '';
        expect(details.match(/```/gu)).toHaveLength(2);
        expect(details.endsWith('\n```')).toBe(true);
      }),
      { numRuns: 100 },
    );
  });

  it('pings the chosen role above the card, names the user and always offers History', () => {
    const open = appealCard(appeal, ban, { username: 'some_user', pingRoleId: '555' });
    const [ping, details] = texts(open);
    expect(ping).toBe('<@&555>');
    expect(details).toContain(`**User:** <@${userId}> · ${markdownName('some_user')} (${userId})`);
    const history = encodeAppealId({ kind: 'history', guildId, caseId: 1, userId });
    expect(JSON.stringify(open.toJSON())).toContain('ap:a:');
    expect(JSON.stringify(open.toJSON())).toContain(history);
    const lifted = appealCard(
      { ...appeal, status: 'accepted', decidedAt: t0, unbanCaseId: 3 },
      ban,
    );
    expect(texts(lifted)[1]).toBe(
      `### 🔓 Closed <t:${t0 / 1000}:f>: the ban was lifted by case #3.`,
    );
    expect(JSON.stringify(lifted.toJSON())).not.toContain('ap:a:');
    expect(JSON.stringify(lifted.toJSON())).toContain(history);
  });

  it('tells the user and /case how the appeal ended', () => {
    const at = `<t:${t0 / 1000}:f>`;
    const reason = 'Still *spamming*';
    const denied = {
      ...appeal,
      status: 'denied' as const,
      decidedBy: staffId,
      decidedAt: t0,
      decisionReason: reason,
    };
    expect(appealStatusText(denied, undefined)).toContain(
      `denied ${at}.\n**Reason:** ${staffText(reason)}`,
    );
    expect(appealCaseLines(denied)).toEqual([
      `**Appeal:** denied by <@${staffId}> ${at}`,
      `**Denial reason:** ${staffText(reason)}`,
    ]);
    const lifted = { ...appeal, status: 'accepted' as const, decidedAt: t0 };
    expect(appealStatusText(lifted, undefined)).toContain(
      `This ban was lifted ${at}, so your appeal was closed.`,
    );
    expect(appealCaseLines(lifted)).toEqual([`**Appeal:** closed ${at}: the ban was lifted.`]);
    expect(appealCaseLines(appeal)).toEqual([`**Appeal:** open since ${at}`]);
    const accepted = { ...lifted, decidedBy: staffId, unbanCaseId: 2 };
    expect(appealStatusText(accepted, undefined)).toContain("couldn't confirm the unban");
    expect(appealCaseLines(accepted)).toEqual([
      `**Appeal:** accepted by <@${staffId}> ${at} (unban case #2)`,
    ]);
  });
});
