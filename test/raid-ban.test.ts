import { container } from '@sapphire/framework';
import { PermissionFlagsBits, RESTJSONErrorCodes } from 'discord.js';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { closeDatabase } from '../src/db/index.js';
import { moderationCases } from '../src/db/schema.js';
import { countNukeAction } from '../src/features/antinuke/detect.js';
import { respondToNuke } from '../src/features/antinuke/respond.js';
import {
  beginQuarantine,
  quarantinedText,
  setAntinukeSettings,
  trust,
} from '../src/features/antinuke/store.js';
import { decodeAppealId } from '../src/features/appeals/custom-ids.js';
import { setAppealsChannel } from '../src/features/appeals/store.js';
import { logMod } from '../src/features/logs/index.js';
import { modLogCard } from '../src/features/logs/mod-cards.js';
import { showCase, showHistory } from '../src/features/moderation/case-views.js';
import { getCase, historyPage } from '../src/features/moderation/cases.js';
import { lockMember, unlockMember } from '../src/features/moderation/member-locks.js';
import { isOwnBanPurge } from '../src/features/moderation/own-deletes.js';
import { recoverPendingCases } from '../src/features/moderation/recovery.js';
import { getTempBan, setTempBan } from '../src/features/moderation/temp-bans.js';
import { runMassBan } from '../src/features/raid/run.js';
import { signal } from './support/antinuke.js';
import { cardText } from './support/card.js';
import { testDatabase } from './support/db.js';
import { makeUser } from './support/interaction.js';
import { modIds } from './support/moderation.js';
import {
  discordError,
  makeRaidWorld,
  type RaidWorld,
  raidBan,
  raider,
  raiders,
} from './support/raid.js';

vi.mock('../src/features/logs/index.js', () => ({ logMod: vi.fn(async () => undefined) }));
vi.mock('../src/features/antinuke/respond.js', () => ({
  respondToNuke: vi.fn(async () => undefined),
}));

const { guildId, actorId, botId, ownerId } = modIds;
let world: RaidWorld;

beforeEach(() => {
  container.db = testDatabase();
  container.logger = { warn: vi.fn(), error: vi.fn() } as never;
  Object.assign(container, { client: { user: makeUser(botId, true) } });
  container.antinukeTracker = undefined;
  container.moderationMemberLocks = undefined;
  container.moderationOwnDeletes = undefined;
  container.confirmRequests = undefined;
  container.raidRuns = undefined;
  vi.mocked(logMod).mockClear();
  vi.mocked(respondToNuke).mockClear();
  world = makeRaidWorld();
});
afterEach(() => {
  vi.useRealTimers();
  closeDatabase(container.db);
});

const ask = (users: readonly string[] | string, options = {}, userId: string = actorId) =>
  raidBan(container.db, world, users, options, userId);
const cases = () => container.db.select().from(moderationCases).all();
const statuses = () => Object.fromEntries(cases().map((row) => [row.targetId, row.status]));
/** The users of each bulk ban Discord was sent. */
const sent = () => world.answer.mock.calls.map(([body]) => body.user_ids);
const logs = () => vi.mocked(logMod).mock.calls.map(([, event]) => event);

function antinuke(threshold: number, mode: 'quarantine' | 'alert' = 'quarantine') {
  setAntinukeSettings(
    container.db,
    guildId,
    { enabled: true, threshold, windowSeconds: 60, mode },
    1,
  );
}

describe('/raid ban', () => {
  it('asks first, then bans everyone in one request with one case each and one log card', async () => {
    setAppealsChannel(container.db, guildId, '70', 1);
    const here = world.join(raider(1));
    const prompt = await ask([raider(2), `<@${raider(1)}>`, raider(3)], {
      reason: ' Raid *wave* ',
      'delete-hours': 24,
    });
    expect(prompt.text).toContain('Ban 3 users?');
    expect(prompt.text).toContain('Raid \\*wave\\*');
    expect(prompt.text).toContain('the last 24 hours');
    expect(prompt.text).toContain('Nobody gets a DM, so nobody gets an **Appeal** button');
    expect(sent()).toEqual([]);
    expect(cases()).toEqual([]);

    expect(await prompt.confirm()).toContain('Banned 3 of 3 users.** Cases #1 to #3.');
    expect(sent()).toEqual([[raider(2), raider(1), raider(3)]]);
    expect(world.answer.mock.calls[0]?.[0].delete_message_seconds).toBe(86_400);
    const headers = world.transport.mock.calls[0]?.[1].headers as Record<string, string>;
    expect(decodeURIComponent(headers['X-Audit-Log-Reason'] ?? '')).toBe(
      `Tincazz case #1 to #3 (${actorId}): Raid *wave*`,
    );
    expect(cases()).toMatchObject(
      [raider(2), raider(1), raider(3)].map((targetId, i) => ({
        id: i + 1,
        targetId,
        actorId,
        action: 'ban',
        status: 'applied',
        reason: 'Raid *wave*',
        expiresAt: null,
      })),
    );
    // Even with appeals on, where every `/ban` DMs.
    expect(here.send).not.toHaveBeenCalled();
    expect(logs()).toHaveLength(1);
    const log = cardText({ components: [modLogCard(logs()[0] as never, 1)] });
    expect(log).toContain('Mass ban · 3 users banned');
    expect(log).toContain('#1 to #3');
    expect(log).toContain(`<@${actorId}>`);
  });

  it('shows each ban in the user’s history, and its case can never open an appeal', async () => {
    setAppealsChannel(container.db, guildId, '70', 1);
    await (await ask([raider(1)])).confirm();
    const [entry] = cases();
    if (!entry) throw new Error('no case');
    expect(historyPage(container.db, guildId, raider(1)).entries).toEqual([entry]);
    const history = await showHistory(
      container.db,
      world.guild as never,
      world.actor as never,
      raider(1),
      false,
    );
    expect(cardText(history)).toContain('#1 · ban · applied');
    expect(cardText(showCase(container.db, entry))).toContain('from a `/raid ban` list');
    expect(decodeAppealId(`ap:o:${guildId}:${entry.id}:${entry.interactionId}`)).toBeUndefined();
  });

  it('reports what it could not read and ignores repeats', async () => {
    const prompt = await ask(`${raider(1)}, <@${raider(1)}>\n*bob* <@&${raider(2)}>`);
    expect(prompt.text).toContain('Ban 1 user?');
    expect(prompt.text).toContain('Not a user ID or mention (2)');
    expect(prompt.text).toContain('\\*bob\\*');
    expect(prompt.text).toContain(`\\<@&${raider(2)}>`);
    expect(prompt.text).toContain('1 repeated entry ignored');
    expect((await ask('nobody here')).asked).toBe(false);
  });

  it('takes 200 users and refuses 201, never a cut list', async () => {
    const over = await ask(raiders(201));
    expect(over.asked).toBe(false);
    expect(over.text).toContain('201 users');
    expect(world.fetchMembers).not.toHaveBeenCalled();

    const prompt = await ask([...raiders(200), raider(1)]);
    expect(await prompt.confirm()).toContain('Banned 200 of 200 users');
    expect(sent()).toEqual([raiders(200)]);
    expect(cases()).toHaveLength(200);
    // Discord answers at most 100 members per request.
    const pages = world.fetchMembers.mock.calls.flatMap(([{ user }]) =>
      Array.isArray(user) ? [user.length] : [],
    );
    expect(pages).toEqual([100, 100, 100, 100]);
  });

  it('keeps the longest prompt and answer inside one card', async () => {
    const long = (prefix: number, count: number) =>
      Array.from({ length: count }, (_, i) => String(10n ** 19n + BigInt(prefix * 1000 + i)));
    const [ready, above, atBot, banned] = [long(1, 50), long(2, 50), long(3, 49), long(4, 48)];
    for (const id of above) world.join(id, 9);
    world.actor.roles.highest.position = 8;
    Object.assign(world.bot.roles.highest, { position: 7 });
    for (const id of atBot) world.join(id, 7);
    for (const id of banned) world.banned.add(id);
    const junk = Array.from({ length: 60 }, (_, i) => `${'*'.repeat(38)}${i}`);
    const users = [...ready, ...above, ...atBot, ...banned, actorId, botId, ownerId];
    const prompt = await ask([...users, ...junk].join(' '), { reason: '*'.repeat(500) });
    expect(prompt.asked).toBe(true);
    expect(prompt.text.length).toBeLessThanOrEqual(4000);
    // Everyone turns out to outrank the staff member except one, who Discord doesn't confirm.
    for (const id of ready.slice(1)) world.join(id, 9);
    world.answer.mockResolvedValueOnce(new Response(null, { status: 502 }));
    expect((await prompt.confirm()).length).toBeLessThanOrEqual(4000);
  });
});

describe('who can be banned', () => {
  it('lists the targets /ban would refuse, with the reason, and asks about the rest only', async () => {
    world.join(raider(1), 1);
    world.actor.roles.highest.position = 12;
    world.join(raider(3), 10); // the same role as the bot
    world.banned.add(raider(4));
    world.join(raider(5), 13);
    const prompt = await ask([
      actorId,
      ownerId,
      botId,
      raider(1),
      raider(3),
      raider(4),
      raider(5),
      raider(6),
    ]);
    expect(prompt.text).toContain('Ban 2 users?');
    const line = (id: string) =>
      prompt.text.split('\n').find((text) => text.startsWith('- ') && text.includes(id));
    expect(line(actorId)).toContain("can't target yourself");
    expect(line(ownerId)).toContain('server owner');
    expect(line(botId)).toContain('this bot');
    expect(line(raider(3))).toContain('at or above mine');
    expect(line(raider(4))).toContain('Already banned');
    expect(line(raider(5))).toContain('at or above yours');
    await prompt.confirm();
    expect(sent()).toEqual([[raider(1), raider(6)]]);
    // Someone already banned gets no new case.
    expect(cases().map(({ targetId }) => targetId)).toEqual([raider(1), raider(6)]);
  });

  it('does not ask when nobody on the list can be banned', async () => {
    world.banned.add(raider(1));
    const prompt = await ask([raider(1), ownerId]);
    expect(prompt.asked).toBe(false);
    expect(prompt.text).toContain('Nobody on that list can be banned');
    expect(prompt.text).toContain('Already banned');
  });

  const { BanMembers, ManageGuild } = PermissionFlagsBits;
  it.each([
    ['the staff member lacks Ban Members', 'actor', BanMembers, 'You need **Ban Members**'],
    ['the staff member lacks Manage Server', 'actor', ManageGuild, 'You need **Manage Server**'],
    ['the bot lacks Ban Members', 'bot', BanMembers, 'I need **Ban Members**'],
    ['the bot lacks Manage Server', 'bot', ManageGuild, 'I need **Manage Server**'],
  ] as const)('refuses at the command and at Confirm when %s', async (_name, who, bit, text) => {
    const prompt = await ask([raider(1)]);
    world[who].permissions.remove(bit);
    expect(await prompt.confirm()).toContain(text);
    const again = await ask([raider(1)]);
    expect(again.asked).toBe(false);
    expect(again.text).toContain(text);
    expect(world.transport).not.toHaveBeenCalled();
    expect(cases()).toEqual([]);
  });

  it('refuses a timed out staff member', async () => {
    world.actor.communicationDisabledUntilTimestamp = Date.now() + 60_000;
    expect((await ask([raider(1)])).text).toContain('timed out');
  });

  it.each(['members', 'bans'] as const)(
    'bans nobody when Discord does not answer about the %s',
    async (what) => {
      const prompt = await ask([raider(1), raider(2)]);
      if (what === 'bans') world.fetchBans.mockRejectedValue(new Error('timeout'));
      else {
        const read = world.fetchMembers.getMockImplementation();
        world.fetchMembers.mockImplementation(async (options) => {
          if (Array.isArray(options.user)) throw new Error('timeout');
          return read?.(options) as never;
        });
      }
      expect(await prompt.confirm()).toContain('Nobody was banned');
      expect(world.transport).not.toHaveBeenCalled();
      expect(cases()).toEqual([]);
    },
  );

  it('finds banned users anywhere in a long ban list', async () => {
    for (const id of raiders(2500)) world.banned.add(id);
    const list = [raider(1), raider(999), raider(1000), raider(1001), raider(2500), raider(2501)];
    const prompt = await ask(list);
    expect(prompt.text).toContain('Ban 1 user?');
    expect(prompt.text).toContain('5 users: Already banned');
    // One read per stretch of the list, not one per user.
    expect(world.fetchBans.mock.calls.length).toBeLessThanOrEqual(3);
  });
});

describe('between the prompt and the ban', () => {
  it('skips and lists whoever outranks the staff member or was banned since', async () => {
    const promoted = world.join(raider(1));
    const prompt = await ask(raiders(3));
    Object.assign(promoted.roles.highest, { position: 9 });
    promoted.roles.highest.comparePositionTo = (other) => 9 - other.position;
    world.banned.add(raider(2));
    const text = await prompt.confirm();
    expect(text).toContain('Banned 1 of 1 user');
    expect(text).toContain('Skipped since the prompt');
    expect(text).toMatch(new RegExp(`at or above yours.*${raider(1)}`, 'u'));
    expect(text).toMatch(new RegExp(`Already banned.*${raider(2)}`, 'u'));
    expect(sent()).toEqual([[raider(3)]]);
  });

  it('never adds a target the prompt left out', async () => {
    world.banned.add(raider(1));
    const prompt = await ask(raiders(2));
    world.banned.delete(raider(1));
    await prompt.confirm();
    expect(sent()).toEqual([[raider(2)]]);
  });

  it('sends nothing when a target is promoted after the last read', async () => {
    const promoted = world.join(raider(1));
    const prompt = await ask(raiders(2), { 'delete-hours': 1 });
    const { bulkBan } = world.guild.members;
    const send = bulkBan.getMockImplementation();
    bulkBan.mockImplementationOnce(async (...args) => {
      promoted.roles.highest.comparePositionTo = (other) => 9 - other.position;
      return send?.(...args) as never;
    });
    const text = await prompt.confirm();
    expect(text).toContain('Nothing was sent');
    expect(text).toContain('at or above yours');
    expect(world.transport).not.toHaveBeenCalled();
    expect(Object.values(statuses())).toEqual(['failed', 'failed']);
    expect(isOwnBanPurge(guildId, raider(1))).toBe(false);
  });

  it('skips a user another action is running for, and frees the rest afterwards', async () => {
    const prompt = await ask(raiders(2));
    lockMember(guildId, raider(1));
    const text = await prompt.confirm();
    expect(text).toContain('still running');
    expect(sent()).toEqual([[raider(2)]]);
    expect(lockMember(guildId, raider(2))).toBe(true);
    // The other action's guard is still its own.
    expect(lockMember(guildId, raider(1))).toBe(false);
    unlockMember(guildId, raider(1));
  });

  it('runs one mass ban at a time per server', async () => {
    const entered = signal();
    const release = signal();
    const [first, second] = [await ask([raider(1)]), await ask([raider(2)])];
    world.answer.mockImplementationOnce(async ({ user_ids }) => {
      entered.resolve();
      await release.promise;
      return Response.json({ banned_users: user_ids, failed_users: [] });
    });
    const running = first.confirm();
    await entered.promise;
    expect(await second.confirm()).toContain('already running');
    release.resolve();
    expect(await running).toContain('Banned 1 of 1');
    expect(sent()).toEqual([[raider(1)]]);
  });
});

describe('the outcome of a mass ban', () => {
  it('settles each case on its own when Discord bans only some', async () => {
    const prompt = await ask(raiders(3), { 'delete-hours': 24 });
    world.answer.mockImplementationOnce(async () => {
      // Marked before the request, so no wiped message is logged.
      for (const id of raiders(3)) expect(isOwnBanPurge(guildId, id)).toBe(true);
      // Reserved before it too, so a crash now leaves a trace.
      expect(Object.values(statuses())).toEqual(['pending', 'pending', 'pending']);
      return Response.json({ banned_users: [raider(1)], failed_users: [raider(2)] });
    });
    const text = await prompt.confirm();
    expect(text).toContain('Banned 1 of 3 users');
    expect(text).toContain(`Refused by Discord (1):** <@${raider(2)}>`);
    expect(text).toContain(`Unconfirmed (1):** <@${raider(3)}>`);
    expect(statuses()).toEqual({
      [raider(1)]: 'applied',
      [raider(2)]: 'failed',
      // In neither list: Discord did not say.
      [raider(3)]: 'unknown',
    });
    expect(raiders(3).map((id) => isOwnBanPurge(guildId, id))).toEqual([true, false, true]);
    expect(logs()).toMatchObject([
      { type: 'mass_ban', banned: [raider(1)], failed: [raider(2)], unknown: [raider(3)] },
    ]);
  });

  it('marks no ban purge when messages are kept', async () => {
    await (await ask([raider(1)])).confirm();
    expect(isOwnBanPurge(guildId, raider(1))).toBe(false);
  });

  it('records a refusal of the whole list as failed', async () => {
    const prompt = await ask(raiders(2));
    world.answer.mockResolvedValueOnce(discordError(RESTJSONErrorCodes.FailedToBanUsers, 400));
    expect(await prompt.confirm()).toContain('Refused by Discord (2)');
    expect(Object.values(statuses())).toEqual(['failed', 'failed']);
  });

  it.each([
    ['a server error', async () => new Response(null, { status: 502 })],
    [
      'a dropped connection',
      async () => {
        throw new Error('read ECONNRESET');
      },
    ],
  ])('leaves %s unconfirmed and never sends it again', async (_name, reply) => {
    const prompt = await ask(raiders(2), { 'delete-hours': 1 });
    world.answer.mockImplementationOnce(reply);
    const text = await prompt.confirm();
    expect(text).toContain('Unconfirmed (2)');
    expect(text).toContain('run `/raid ban` with the same list');
    expect(world.transport).toHaveBeenCalledOnce();
    expect(Object.values(statuses())).toEqual(['unknown', 'unknown']);
    // They may be banned, so their wipe may be under way.
    expect(isOwnBanPurge(guildId, raider(1))).toBe(true);
    expect(await prompt.confirm()).toContain('already used');
    expect(world.transport).toHaveBeenCalledOnce();
  });

  it('waits out a rate limit, which Discord answers before doing anything', async () => {
    const prompt = await ask([raider(1)]);
    world.answer.mockResolvedValueOnce(
      new Response(null, { status: 429, headers: { 'Retry-After': '0.001' } }),
    );
    expect(await prompt.confirm()).toContain('Banned 1 of 1');
    expect(world.transport).toHaveBeenCalledTimes(2);
  });

  it('leaves cases it could not settle to the startup recovery', async () => {
    const prompt = await ask(raiders(2));
    container.db.$client.exec(`
      CREATE TRIGGER fail_settle BEFORE UPDATE ON moderation_cases
      WHEN OLD.id = 2 BEGIN SELECT RAISE(ABORT, 'simulated'); END;
    `);
    const text = await prompt.confirm();
    expect(text).toContain('Banned 2 of 2');
    expect(text).toContain("couldn't save the result");
    expect(logs()).toMatchObject([{ type: 'mass_ban', saved: false }]);
    // All or nothing: not one case settled and one lost.
    expect(Object.values(statuses())).toEqual(['pending', 'pending']);

    // The restart.
    container.db.$client.exec('DROP TRIGGER fail_settle');
    expect(recoverPendingCases(container.db)).toHaveLength(2);
    expect(Object.values(statuses())).toEqual(['unknown', 'unknown']);
    expect(world.transport).toHaveBeenCalledOnce();
  });

  it('sends nothing when the cases cannot be saved', async () => {
    const prompt = await ask(raiders(2));
    container.db.$client.exec(`
      CREATE TRIGGER fail_reserve BEFORE INSERT ON moderation_cases
      WHEN NEW.id = 2 BEGIN SELECT RAISE(ABORT, 'simulated'); END;
    `);
    expect(await prompt.confirm()).toContain("couldn't record the cases");
    expect(world.transport).not.toHaveBeenCalled();
    expect(cases()).toEqual([]);
  });

  it('bans once for a double press', async () => {
    const prompt = await ask(raiders(2));
    const texts = await Promise.all([prompt.confirm(), prompt.confirm()]);
    expect(texts.filter((text) => text.includes('Banned 2 of 2'))).toHaveLength(1);
    expect(texts.filter((text) => text.includes('already used'))).toHaveLength(1);
    expect(world.transport).toHaveBeenCalledOnce();
    expect(cases()).toHaveLength(2);
  });

  it('finds the cases of a repeated request even when the ban never showed up', async () => {
    const request = { token: '900', ids: raiders(2), reason: 'x', deleteHours: 0 };
    const run = () => runMassBan(container.db, world.guild as never, actorId, botId, request);
    world.answer.mockResolvedValueOnce(new Response(null, { status: 502 }));
    await run();
    const again = await run();
    expect(again.ok).toBe(false);
    expect(again.text).toContain('already has a case');
    expect(world.transport).toHaveBeenCalledOnce();
    expect(cases()).toHaveLength(2);
  });

  it('drops the end of an older timed ban, which must not lift the new one', async () => {
    setTempBan(container.db, {
      guildId,
      userId: raider(1),
      caseId: 99,
      expiresAt: Date.now() + 60_000,
      banReason: 'old',
    });
    await (await ask([raider(1)])).confirm();
    expect(getTempBan(container.db, guildId, raider(1))).toBeUndefined();
  });
});

describe('anti-nuke and /raid ban', () => {
  it('allows a list just under the limit without setting it off, and counts every ban', async () => {
    antinuke(5);
    expect((await ask(raiders(5))).text).toContain('leaves you 4 bans');
    expect(await (await ask(raiders(4))).confirm()).toContain('Banned 4 of 4');
    expect(respondToNuke).not.toHaveBeenCalled();
    // All four count, so there is no room left, and one more ban by hand sets it off.
    const more = await ask([raider(9)]);
    expect(more.asked).toBe(false);
    expect(more.text).toContain('leaves you no bans');
    countNukeAction(world.guild as never, {
      actorId,
      id: 'audit:1',
      at: Date.now(),
      action: 'ban',
    });
    expect(respondToNuke).toHaveBeenCalledOnce();
  });

  it('checks the allowance again at Confirm', async () => {
    antinuke(5);
    const prompt = await ask(raiders(4));
    countNukeAction(world.guild as never, {
      actorId,
      id: 'audit:1',
      at: Date.now(),
      action: 'channel-delete',
    });
    expect(await prompt.confirm()).toContain('leaves you 3 bans');
    expect(world.transport).not.toHaveBeenCalled();
    expect(cases()).toEqual([]);
  });

  it('checks it once more when the request is sent', async () => {
    antinuke(5);
    const prompt = await ask(raiders(4));
    const { bulkBan } = world.guild.members;
    const send = bulkBan.getMockImplementation();
    bulkBan.mockImplementationOnce(async (...args) => {
      const event = { actorId, id: 'audit:1', at: Date.now(), action: 'ban' } as const;
      countNukeAction(world.guild as never, event);
      return send?.(...args) as never;
    });
    expect(await prompt.confirm()).toContain('Nothing was sent');
    expect(world.transport).not.toHaveBeenCalled();
  });

  it('counts only targets that will be banned, and gives the allowance back after the window', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    antinuke(3);
    world.banned.add(raider(1));
    await (await ask(raiders(3))).confirm();
    expect(sent()).toEqual([[raider(2), raider(3)]]);
    expect((await ask([raider(4)])).asked).toBe(false);
    vi.setSystemTime(Date.now() + 60_001);
    expect((await ask([raider(4)])).asked).toBe(true);
  });

  it('counts unconfirmed bans but not refused ones', async () => {
    antinuke(4);
    const refused = await ask(raiders(3));
    world.answer.mockResolvedValueOnce(discordError(RESTJSONErrorCodes.FailedToBanUsers, 400));
    await refused.confirm();
    const uncertain = await ask(raiders(3));
    expect(uncertain.asked).toBe(true);
    world.answer.mockResolvedValueOnce(new Response(null, { status: 502 }));
    await uncertain.confirm();
    expect((await ask([raider(9)])).text).toContain('leaves you no bans');
  });

  it('holds in alert mode too', async () => {
    antinuke(2, 'alert');
    expect((await ask(raiders(2))).asked).toBe(false);
  });

  it('sets no limit on the owner or a trusted member, whose bans still alert', async () => {
    antinuke(2);
    const owner = world.members.get(ownerId);
    Object.assign(owner?.permissions ?? {}, { has: () => true });
    expect(await (await ask(raiders(5), {}, ownerId)).confirm()).toContain('Banned 5 of 5');
    expect(respondToNuke).not.toHaveBeenCalled();
    trust(container.db, guildId, actorId, 1);
    expect(await (await ask(raiders(5, 10))).confirm()).toContain('Banned 5 of 5');
    expect(respondToNuke).toHaveBeenCalled();
  });

  it('refuses a quarantined member at the command and at Confirm', async () => {
    const prompt = await ask([raider(1)]);
    beginQuarantine(container.db, { guildId, userId: actorId, roleIds: [], now: 1 });
    expect(await prompt.confirm()).toBe(quarantinedText('?'));
    const again = await ask([raider(1)]);
    expect(again.asked).toBe(false);
    expect(again.text).toBe(quarantinedText('?'));
    expect(world.transport).not.toHaveBeenCalled();
  });
});

describe('the mass ban card', () => {
  it('fits 200 users and the longest reason, and names the groups', () => {
    const ids = Array.from({ length: 200 }, (_, i) => String(10n ** 19n + BigInt(i)));
    const event = {
      type: 'mass_ban' as const,
      actorId,
      firstCaseId: 1,
      lastCaseId: 600,
      reason: '*'.repeat(500),
      deleteHours: 168,
      banned: ids,
      failed: ids,
      unknown: ids,
      saved: false,
    };
    const text = cardText({ components: [modLogCard(event, 1)] });
    expect(text.length).toBeLessThan(4000);
    expect(text).toContain('and 185 more');
    expect(text).toContain("couldn't save these results");
    expect(text).toContain('Nobody was sent a DM');
  });
});

it('keeps an unrelated case untouched by a settled mass ban', async () => {
  await (await ask([raider(1)])).confirm();
  const before = getCase(container.db, guildId, 1);
  await (await ask([raider(2)])).confirm();
  expect(
    container.db.select().from(moderationCases).where(eq(moderationCases.id, 1)).get(),
  ).toEqual(before);
});
