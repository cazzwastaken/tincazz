import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { closeDatabase, type Db, openDatabase } from '../src/db/index.js';
import { addHallExempt, hallOfFame } from '../src/features/halloffame/index.js';
import { modLogCard } from '../src/features/logs/cards.js';
import {
  channelInfo,
  guildId,
  hallChannelId,
  harness,
  messageId,
  people,
  sourceChannelId,
  t0,
} from './support/hall-discord.js';

let db: Db;
beforeEach(() => {
  db = openDatabase(':memory:');
  vi.useFakeTimers({ now: t0 });
});
afterEach(() => {
  vi.useRealTimers();
  closeDatabase(db);
});

/** A source only the role `member` can view, and a hall that everyone can. */
function blocked() {
  const h = harness(db, vi);
  h.fake.channels.set(
    sourceChannelId,
    channelInfo(sourceChannelId, 'general', {
      audience: ['member'],
      everyoneId: guildId,
      overwrites: { denied: [guildId], deniedRoles: [], allowedRoles: ['member'] },
    }),
  );
  h.fake.addMessage();
  h.fake.react(messageId, '⭐', people(0, 5));
  return h;
}

async function reactAndSettle(h: ReturnType<typeof harness>, user = '2000') {
  h.add(user);
  await h.settle();
}

const reasons = (h: ReturnType<typeof harness>) => JSON.stringify(h.report.mock.calls);

describe('hall of fame blocked notices', () => {
  it('says which roles keep a channel out of the hall', async () => {
    const h = blocked();
    await reactAndSettle(h);

    expect(h.fake.log.send).toHaveLength(0);
    expect(h.report).toHaveBeenCalledTimes(1);
    expect(h.report.mock.calls[0]?.[0]).toBe(guildId);
    expect(h.report.mock.calls[0]?.[1]).toMatchObject({
      type: 'hall_blocked',
      channelId: sourceChannelId,
      messageId,
    });
    expect(reasons(h)).toContain(
      `Can see <#${hallChannelId}> but not <#${sourceChannelId}>: @everyone`,
    );
    expect(reasons(h)).toContain(`must deny View Channel too: @everyone`);
  });

  it('repeats at most once an hour, or after the failures are forgotten', async () => {
    const h = blocked();
    await reactAndSettle(h, '2000');
    await reactAndSettle(h, '2001');
    expect(h.report).toHaveBeenCalledTimes(1);

    h.runner.forgetFailures(hallChannelId);
    await reactAndSettle(h, '2002');
    expect(h.report).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(hallOfFame.blockedNoticeMs);
    await reactAndSettle(h, '2003');
    expect(h.report).toHaveBeenCalledTimes(3);
  });

  it('names the permissions the bot is missing in the hall', async () => {
    const h = harness(db, vi);
    const hall = channelInfo(hallChannelId, 'hall');
    h.fake.channels.set(hallChannelId, {
      ...hall,
      can: { ...hall.can, attachFiles: false, readHistory: false },
    });
    h.fake.addMessage();
    await reactAndSettle(h);
    expect(reasons(h)).toContain(
      `I'm missing Read Message History, Attach Files in <#${hallChannelId}>`,
    );
  });

  it('says an age-restricted channel needs an age-restricted hall', async () => {
    const h = harness(db, vi);
    h.fake.channels.set(sourceChannelId, channelInfo(sourceChannelId, 'x', { nsfw: true }));
    h.fake.addMessage();
    await reactAndSettle(h);
    expect(reasons(h)).toContain('age-restricted');
  });

  it.each([
    ['fetchMessage', `Discord refused to let me read <#${sourceChannelId}>`],
    ['send', `Discord refused my post in <#${hallChannelId}>`],
  ] as const)('reports a refused %s', async (call, text) => {
    const h = harness(db, vi);
    h.fake.addMessage();
    h.fake.react(messageId, '\u2b50', people(0, 5));
    h.fake.faults[call] = 'forbidden';
    await reactAndSettle(h);
    expect(reasons(h)).toContain(text);
  });

  it('stays quiet about exempt channels and messages that post', async () => {
    const h = harness(db, vi);
    h.fake.addMessage();
    h.fake.react(messageId, '⭐', people(0, 5));
    await reactAndSettle(h);
    expect(h.fake.log.send).toHaveLength(1);

    addHallExempt(db, guildId, sourceChannelId, t0);
    await reactAndSettle(h, '2001');
    expect(h.report).not.toHaveBeenCalled();
  });

  it('draws a card with the message link, the reasons and how to silence it', () => {
    const card = JSON.stringify(
      modLogCard(
        {
          type: 'hall_blocked',
          guildId: '10',
          channelId: '20',
          messageId: '100',
          reasons: ['because'],
        },
        t0,
      ).toJSON(),
    );
    expect(card).toContain('https://discord.com/channels/10/20/100');
    expect(card).toContain('because');
    expect(card).toContain('/settings halloffame exempt');
  });
});
