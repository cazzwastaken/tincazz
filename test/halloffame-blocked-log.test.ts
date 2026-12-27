import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { closeDatabase, type Db } from '../src/db/index.js';
import { addHallAllowed, hallOfFame, removeHallAllowed } from '../src/features/halloffame/index.js';
import { configLogCard } from '../src/features/logs/config-cards.js';
import { testDatabase } from './support/db.js';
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
  db = testDatabase();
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
      `@everyone can open <#${hallChannelId}> and is blocked from <#${sourceChannelId}>.`,
    );
    expect(reasons(h)).not.toContain('must deny View Channel too');
  });

  it('explains when a custom role is checked with only @everyone', async () => {
    const h = blocked();
    h.fake.channels.set(
      hallChannelId,
      channelInfo(hallChannelId, 'hall', { audience: ['member', '101'], everyoneId: guildId }),
    );
    await reactAndSettle(h);
    expect(reasons(h)).toContain(
      `Checked with @everyone alone, <@&101> can open <#${hallChannelId}> but cannot open <#${sourceChannelId}>.`,
    );
  });

  it('posts with refreshed channel overwrites when cached permissions would block it', async () => {
    const h = blocked();
    const cached = h.fake.channel.bind(h.fake);
    const lookups = vi.spyOn(h.fake, 'channel').mockImplementation(async (guild, id, refresh) => {
      if (id === sourceChannelId && refresh) {
        h.fake.channels.set(id, channelInfo(id, 'general'));
      }
      return cached(guild, id, refresh);
    });

    await reactAndSettle(h);

    expect(lookups).toHaveBeenCalledWith(guildId, sourceChannelId, true);
    expect(lookups).toHaveBeenCalledWith(guildId, hallChannelId, true);
    expect(h.fake.log.send).toHaveLength(1);
    expect(h.report).not.toHaveBeenCalled();
  });

  it('repeats at most once an hour, or after the failures are forgotten', async () => {
    const h = blocked();
    const lookups = vi.spyOn(h.fake, 'channel');
    await reactAndSettle(h, '2000');
    await reactAndSettle(h, '2001');
    expect(h.report).toHaveBeenCalledTimes(1);
    expect(lookups.mock.calls.filter(([, , refresh]) => refresh)).toHaveLength(2);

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

  it('stays quiet about channels that are not allowed and messages that post', async () => {
    const h = harness(db, vi);
    h.fake.addMessage();
    h.fake.react(messageId, '⭐', people(0, 5));
    await reactAndSettle(h);
    expect(h.fake.log.send).toHaveLength(1);

    addHallAllowed(db, guildId, '21', t0);
    removeHallAllowed(db, guildId, sourceChannelId);
    await reactAndSettle(h, '2001');
    expect(h.report).not.toHaveBeenCalled();
  });

  it('draws a card with the message link, the reasons and how to silence it', () => {
    const card = JSON.stringify(
      configLogCard(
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
    expect(card).toContain('/settings halloffame disallow');
  });
});
