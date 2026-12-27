import { container } from '@sapphire/framework';
import {
  Collection,
  PermissionFlagsBits,
  PermissionsBitField,
  REST,
  RESTJSONErrorCodes,
  Routes,
} from 'discord.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import type { Db } from '../src/db/index.js';
import {
  antinukeQuarantineRoles,
  antinukeQuarantines,
  ledger,
  ticketStaffRoles,
} from '../src/db/schema.js';
import { credit, findWallet, getOrCreateWallet } from '../src/features/economy/index.js';
import { jackpotSetCommand } from '../src/features/gamba/jackpot-command.js';
import { gateRoleProblem } from '../src/features/gate/checks.js';
import { setJoinGate } from '../src/features/gate/store.js';
import { setGiveawaySettings } from '../src/features/giveaways/settings.js';
import { logConfig, logEconomy } from '../src/features/logs/send.js';
import { moderationRequest } from '../src/features/moderation/rest.js';
import { addRolePanelRole } from '../src/features/role-panels/store.js';
import { addAlwaysRole } from '../src/features/roles/store.js';
import { roleFacts } from '../src/features/settings/autorole.js';
import { roleCleanups } from '../src/features/settings/cleanup.js';
import { addAutoRole, setJackpotRole } from '../src/features/settings/store.js';
import { shopCard } from '../src/features/shop/cards.js';
import { shopRoleTimerLimits } from '../src/features/shop/config.js';
import { decodeShopId } from '../src/features/shop/custom-ids.js';
import type { Offer } from '../src/features/shop/offer.js';
import { buyRole } from '../src/features/shop/role-buy.js';
import { cachedShopRoleProblem } from '../src/features/shop/role-checks.js';
import { reservePurchase } from '../src/features/shop/role-purchase.js';
import {
  endPurchasesOf,
  latestPurchase,
  removeShopRole,
  setShopRole,
  shopRoleItemList,
  shopRoleTaken,
} from '../src/features/shop/role-store.js';
import { startShopRoleTimer } from '../src/features/shop/role-timer.js';
import { shopAddCommand, shopRemoveCommand } from '../src/features/shop/settings-command.js';
import { cardButtons, cardText } from './support/card.js';
import { testDatabase } from './support/db.js';
import { deferred } from './support/deferred.js';
import { apiError } from './support/discord-errors.js';
import { testEnv } from './support/env.js';
import { openGiveaway } from './support/giveaways.js';
import { makeButton, makeChatInput } from './support/interaction.js';
import { expectLedgerConsistent } from './support/ledger.js';

vi.mock('../src/features/logs/send.js', () => ({
  logMod: vi.fn(async () => undefined),
  logConfig: vi.fn(async () => true),
  logEconomy: vi.fn(async () => undefined),
  sendLog: vi.fn(async () => true),
}));

const guildId = '100000000000000001';
const userId = '100000000000000003';
const botId = '100000000000000004';
const roleId = '100000000000000010';
const otherRole = '100000000000000020';
const who = { guildId, userId };
const hour = 60 * 60_000;
const day = 24 * hour;
const t0 = 1_800_000_000_000;
const start = 10_000;
const price = 1_000;

type Answer = (method: string) => Promise<Response> | Response;
const noContent = () => new Response(null, { status: 204 });
const discordError = (code: number, status: number) =>
  new Response(JSON.stringify({ code, message: 'Test' }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

let db: Db;
/** The roles Discord says each member has; a member not in here left. */
let held: Map<string, Set<string>>;
/** The write requests that reached Discord. */
let requests: string[];
let answer: Answer;
let guild: ReturnType<typeof makeGuild>;
let discord: { guilds: { cache: Map<string, unknown> } };
let stop: (() => void) | undefined;

const makeRole = (id: string, position: number, permissions = 0n, name = 'VIP') => ({
  id,
  name,
  guild: { id: guildId },
  position,
  managed: false,
  permissions: { bitfield: permissions },
});

/** A guild whose role writes go through the bot's real REST guard to `answer`. */
function makeGuild() {
  const rest = new REST({
    offset: 0,
    makeRequest: moderationRequest(async (url, options) => {
      const [, user, role] = /members\/(\d+)\/roles\/(\d+)$/.exec(url) ?? [];
      requests.push(`${options.method} ${role}`);
      const response = await answer(options.method as string);
      if (response.ok && user && role) {
        if (options.method === 'PUT') held.get(user)?.add(role);
        else held.get(user)?.delete(role);
      }
      return response as never;
    }),
  }).setToken('test');
  const roles = new Collection([
    [guildId, makeRole(guildId, 0)],
    [roleId, makeRole(roleId, 2)],
    [botId, makeRole(botId, 10, PermissionFlagsBits.ManageRoles)],
  ]);
  const me = {
    id: botId,
    roles: { cache: new Map([[botId, {}]]), highest: { position: 10 } },
    permissions: new PermissionsBitField(PermissionFlagsBits.ManageRoles),
  };
  const fetch = vi.fn(async ({ user }: { user: string }) => {
    const mine = held.get(user);
    if (!mine) throw apiError(RESTJSONErrorCodes.UnknownMember, 404);
    return {
      id: user,
      guild: self,
      pending: false,
      joinedTimestamp: t0 - day,
      permissions: new PermissionsBitField(PermissionsBitField.All),
      roles: {
        cache: new Map([...mine].map((id) => [id, {}])),
        highest: { position: 9 },
        add: (role: string, reason: string) =>
          rest.put(Routes.guildMemberRole(guildId, user, role), { reason }),
      },
    };
  });
  const self = {
    rest,
    id: guildId,
    name: 'Test',
    ownerId: '1',
    available: true,
    roles: { cache: roles, everyone: roles.get(guildId), fetch: async () => roles },
    channels: { cache: new Collection(), fetch: async () => new Collection() },
    members: {
      me,
      cache: new Map(),
      fetch,
      fetchMe: async () => me,
      removeRole: ({ user, role, reason }: { user: string; role: string; reason: string }) =>
        rest.delete(Routes.guildMemberRole(guildId, user, role), { reason }),
    },
  };
  return self;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: t0 });
  vi.clearAllMocks();
  db = testDatabase();
  container.db = db;
  container.logger = { warn: vi.fn(), error: vi.fn(), info: vi.fn() } as never;
  held = new Map([[userId, new Set()]]);
  requests = [];
  answer = noContent;
  guild = makeGuild();
  discord = { guilds: { cache: new Map([[guildId, guild]]) } };
  getOrCreateWallet(db, guildId, userId, t0);
  credit(db, { ...who, amount: start - balance(), reason: 'admin_grant', now: t0 });
  list(30 * day);
});
afterEach(() => {
  stop?.();
  stop = undefined;
  vi.useRealTimers();
});

const balance = () => findWallet(db, guildId, userId)?.balance ?? 0;
const list = (durationMs: number | null, cost = price) =>
  setShopRole(db, { guildId, roleId, price: cost, durationMs }, Date.now());
const itemId = () => shopRoleItemList(db, guildId)[0]?.id as number;
const purchase = () => latestPurchase(db, who, roleId);
const roleCoins = () =>
  db
    .select()
    .from(ledger)
    .all()
    .filter((row) => row.reason.startsWith('shop_role'))
    .map((row) => `${row.reason} ${row.delta}`);
const paidBack = ['shop_role -1000', 'shop_role_refund 1000'];
const startTimer = () => {
  stop = startShopRoleTimer(discord as never);
};
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

/** The card the member looks at, and the offer on its buy button. */
const view = () =>
  shopCard(
    db,
    { ...who, guild: guild as never, roleIds: held.get(userId) },
    `role-${itemId()}`,
    Date.now(),
  );
function offered(card = view()): Offer {
  for (const id of cardButtons({ components: [card] })) {
    const decoded = decodeShopId(id);
    if (decoded?.kind === 'buy') return { price: decoded.price, token: decoded.token };
  }
  throw new Error(`Nothing to buy: ${cardText({ components: [card] })}`);
}
const press = (offer: Offer, item = itemId()) => buyRole(guild as never, userId, item, offer);
const buy = () => press(offered());

describe('buying a role', () => {
  it('charges once, gives the role and says so in the log', async () => {
    const { notice } = await buy();
    expect(notice).toMatchObject({ ok: true });
    expect(notice.text).toContain('Balance: 9,000');
    expect(held.get(userId)).toContain(roleId);
    expect(purchase()).toMatchObject({ status: 'active', expiresAt: t0 + 30 * day });
    expect(roleCoins()).toEqual(['shop_role -1000']);
    expect(logEconomy).toHaveBeenCalledExactlyOnceWith(
      guildId,
      expect.objectContaining({ type: 'shop_role_bought', price, renewed: false }),
    );
    expectLedgerConsistent(db);
  });

  it('charges a double press and a second device once', async () => {
    const offer = offered();
    const results = await Promise.all([press(offer), press(offer), press(offer)]);
    expect(results.filter(({ notice }) => notice.ok)).toHaveLength(1);
    expect(roleCoins()).toEqual(['shop_role -1000']);
    expect(requests).toEqual([`PUT ${roleId}`]);
    const again = await press(offer);
    expect(again.notice).toMatchObject({ ok: false });
    expect(balance()).toBe(9_000);
  });

  it('pays back once when Discord refuses', async () => {
    answer = () => discordError(RESTJSONErrorCodes.MissingPermissions, 403);
    const { notice } = await buy();
    expect(notice.text).toContain('you got your coins back. Balance: 10,000');
    startTimer();
    await pass(2 * hour);
    expect(roleCoins()).toEqual(paidBack);
    expect(balance()).toBe(start);
    expect(purchase()?.status).toBe('refunded');
    expect(logEconomy).toHaveBeenCalledExactlyOnceWith(
      guildId,
      expect.objectContaining({ type: 'shop_role_refunded', cause: 'refused' }),
    );
  });

  it('keeps the purchase when an unclear answer turns out to have given the role', async () => {
    startTimer();
    answer = () => {
      held.get(userId)?.add(roleId);
      throw new Error('socket hang up');
    };
    const { notice } = await buy();
    expect(notice.text).toContain("didn't confirm");
    expect(purchase()?.status).toBe('pending');
    // Neither another purchase nor a guess while it is open.
    expect(cardText({ components: [view()] })).toContain('being checked');
    expect(balance()).toBe(9_000);
    await pass(shopRoleTimerLimits.settleAfterMs);
    expect(purchase()?.status).toBe('active');
    expect(roleCoins()).toEqual(['shop_role -1000']);
    expect(requests).toEqual([`PUT ${roleId}`]);
  });

  it('pays back once when an unclear answer turns out to have given nothing', async () => {
    startTimer();
    answer = () => {
      throw new Error('socket hang up');
    };
    await buy();
    expect(balance()).toBe(9_000);
    await pass(shopRoleTimerLimits.settleAfterMs - 1);
    expect(balance()).toBe(9_000);
    // The first read fails too: it is asked again, not guessed.
    guild.members.fetch.mockRejectedValueOnce(new Error('timeout'));
    await pass(1);
    expect(purchase()?.status).toBe('pending');
    await pass(shopRoleTimerLimits.retryMs);
    expect(roleCoins()).toEqual(paidBack);
    await pass(3 * hour);
    expect(balance()).toBe(start);
  });

  it.each([
    ['pays back', false, 'refunded', paidBack],
    ['keeps the purchase', true, 'active', ['shop_role -1000']],
  ])('%s after a crash between the debit and the answer', async (_what, given, status, coins) => {
    reservePurchase(db, who, itemId(), offered(), Date.now());
    if (given) held.get(userId)?.add(roleId);
    startTimer();
    await pass(shopRoleTimerLimits.settleAfterMs);
    expect(purchase()?.status).toBe(status);
    expect(roleCoins()).toEqual(coins);
    await pass(2 * hour);
    expect(roleCoins()).toEqual(coins);
  });

  it('refuses a price or duration changed after the card was shown, and a removed role', async () => {
    const shown = offered();
    const item = itemId();
    list(30 * day, 1_500);
    expect((await press(shown)).notice.text).toContain('changed since the card was shown');
    // Back to the old price, but for a shorter time.
    list(1 * day);
    expect((await press(shown)).notice.text).toContain('changed since the card was shown');
    removeShopRole(db, guildId, roleId);
    list(30 * day);
    expect((await press(shown, item)).notice.text).toContain('no longer for sale');
    expect(roleCoins()).toEqual([]);
    expect(requests).toEqual([]);
  });

  it.each([
    [
      'gained a moderator permission',
      { permissions: { bitfield: PermissionFlagsBits.KickMembers } },
    ],
    ['moved above the bot', { position: 11 }],
    ['became managed', { managed: true }],
  ])('refuses a listed role that %s', async (_what, change) => {
    const shown = offered();
    Object.assign(guild.roles.cache.get(roleId) as object, change);
    const { notice } = await press(shown);
    expect(notice.text).toContain("I can't sell");
    expect(cardButtons({ components: [view()] }).some((id) => id.includes(':buy:'))).toBe(false);
    expect(balance()).toBe(start);
    expect(requests).toEqual([]);
  });

  it('refuses someone who has the role already, without charging', async () => {
    const shown = offered();
    held.get(userId)?.add(roleId);
    expect((await press(shown)).notice.text).toBe(
      'You already have this role. Nothing was charged.',
    );
    expect(balance()).toBe(start);
  });

  it('pays back a member who left before the role came', async () => {
    const shown = offered();
    answer = () => {
      held.delete(userId);
      return discordError(RESTJSONErrorCodes.UnknownMember, 404);
    };
    await press(shown);
    expect(roleCoins()).toEqual(paidBack);
    expect(purchase()?.status).toBe('refunded');
  });

  it('sells nothing in a quarantine, also one that starts while the request waits', async () => {
    const shown = offered();
    const blocked = { ...who, createdAt: t0 };
    db.insert(antinukeQuarantines).values(blocked).run();
    expect((await press(shown)).notice.text).toContain('Anti-nuke');
    expect(roleCoins()).toEqual([]);

    db.delete(antinukeQuarantines).run();
    // Another role change of the same member holds the queue, so the purchase has to wait.
    const gate = deferred<Response>();
    answer = () => gate.promise;
    const other = guild.rest.put(Routes.guildMemberRole(guildId, userId, otherRole));
    const buying = press(shown);
    await pass(0);
    db.insert(antinukeQuarantines).values(blocked).run();
    gate.resolve(noContent());
    await other;
    await buying;
    expect(held.get(userId)).not.toContain(roleId);
    expect(requests).toEqual([`PUT ${otherRole}`]);
    expect(roleCoins()).toEqual(paidBack);
    expect(balance()).toBe(start);
  });

  it('can be bought again after staff took the role away', async () => {
    await buy();
    held.get(userId)?.delete(roleId);
    expect(await buy()).toMatchObject({ notice: { ok: true } });
    expect(held.get(userId)).toContain(roleId);
    expect(balance()).toBe(8_000);
  });

  it('pays back once when the role is deleted while Discord is asked', async () => {
    answer = () => {
      for (const cleanup of roleCleanups) cleanup.run(db, { id: roleId, guildId }, Date.now());
      return discordError(RESTJSONErrorCodes.UnknownRole, 404);
    };
    const { notice } = await buy();
    expect(notice.text).toContain('you got your coins back');
    expect(roleCoins()).toEqual(paidBack);
    expect(shopRoleItemList(db, guildId)).toEqual([]);
  });
});

/** Whatever Discord answered to a read may be old by the time the read is over. */
describe('reads that finish after something else changed', () => {
  /** Holds the next press's reads open after its member was read; returns what lets it go on. */
  function slowRead() {
    const gate = deferred<Collection<string, never>>();
    vi.spyOn(guild.channels, 'fetch').mockImplementationOnce(() => gate.promise);
    return () => gate.resolve(new Collection());
  }

  it('leave alone a purchase another press made meanwhile, and its end', async () => {
    startTimer();
    const offer = offered();
    const finish = slowRead();
    const late = press(offer);
    await pass(0);
    expect((await press(offer)).notice.ok).toBe(true);
    finish();
    expect(await late).toMatchObject({ notice: { ok: false }, holds: true });
    expect(purchase()).toMatchObject({ status: 'active', expiresAt: t0 + 30 * day });
    expect(balance()).toBe(9_000);
    await pass(30 * day);
    expect(held.get(userId)).not.toContain(roleId);
    expect(purchase()?.status).toBe('ended');
  });

  it('leave alone a purchase the timer settled meanwhile', async () => {
    startTimer();
    const offer = offered();
    const finish = slowRead();
    const late = press(offer);
    await pass(0);
    answer = () => {
      held.get(userId)?.add(roleId);
      throw new Error('socket hang up');
    };
    await press(offer);
    await pass(shopRoleTimerLimits.settleAfterMs);
    expect(purchase()?.status).toBe('active');
    finish();
    expect((await late).notice.ok).toBe(false);
    expect(purchase()?.status).toBe('active');
    expect(roleCoins()).toEqual(['shop_role -1000']);
  });

  it('charge nothing for a renewal when the role was taken back meanwhile', async () => {
    startTimer();
    await buy();
    await pass(30 * day - 1);
    const offer = offered();
    const finish = slowRead();
    const late = press(offer);
    await pass(1);
    expect(purchase()?.status).toBe('ended');
    finish();
    expect((await late).notice.ok).toBe(false);
    expect(balance()).toBe(9_000);
    expect(requests).toEqual([`PUT ${roleId}`, `DELETE ${roleId}`]);
  });

  it('sell nothing new while the role is being taken back, or is due to be', async () => {
    startTimer();
    await buy();
    // Staff took it already, so the member read shows no role while the timer's request runs.
    held.get(userId)?.delete(roleId);
    const early = offered();
    await pass(30 * day - 1);
    const finish = slowRead();
    const late = press(early);
    const removal = deferred<Response>();
    answer = (method) => (method === 'DELETE' ? removal.promise : noContent());
    await pass(1);
    finish();
    expect((await late).notice.text).toContain('Your time is up');
    expect((await press(early)).notice.text).toContain('Your time is up');
    expect(purchase()?.status).toBe('active');
    removal.resolve(noContent());
    await pass(0);
    expect(purchase()?.status).toBe('ended');
    expect(await buy()).toMatchObject({ notice: { ok: true } });
    expect(held.get(userId)).toContain(roleId);
    expect(balance()).toBe(8_000);
  });

  it('pay nothing back when the queued request went out during the read', async () => {
    startTimer();
    const queue = deferred<Response>();
    answer = () => queue.promise;
    const other = guild.rest.put(Routes.guildMemberRole(guildId, userId, otherRole));
    const buying = buy();
    // The purchase waits so long that the timer reads the member: no role yet.
    const read = deferred<unknown>();
    const before = await guild.members.fetch({ user: userId });
    await pass(0);
    guild.members.fetch.mockImplementationOnce(() => read.promise as never);
    await pass(shopRoleTimerLimits.claimMs);
    // Now the request runs, gives the role and gets no answer, and the read is slower still.
    answer = () => {
      held.get(userId)?.add(roleId);
      throw new Error('socket hang up');
    };
    queue.resolve(noContent());
    await other;
    await buying;
    expect(held.get(userId)).toContain(roleId);
    await pass(2 * shopRoleTimerLimits.settleAfterMs);
    read.resolve(before);
    await pass(shopRoleTimerLimits.settleAfterMs);
    expect(purchase()?.status).toBe('active');
    expect(roleCoins()).toEqual(['shop_role -1000']);
  });

  it('settle a purchase whose press failed after Discord gave the role', async () => {
    startTimer();
    // Saving the outcome fails once; nothing else would wake the timer.
    answer = () => {
      db.$client.exec(
        "create trigger broken before update of status on shop_role_purchases begin select raise(abort, 'disk'); end",
      );
      return noContent();
    };
    await expect(buy()).rejects.toThrow();
    db.$client.exec('drop trigger broken');
    expect(purchase()?.status).toBe('pending');
    await pass(shopRoleTimerLimits.claimMs);
    expect(purchase()?.status).toBe('active');
    expect(roleCoins()).toEqual(['shop_role -1000']);
  });

  it('settle a purchase from before a restart once, whatever is pressed meanwhile', async () => {
    const offer = offered();
    reservePurchase(db, who, itemId(), offer, Date.now());
    held.get(userId)?.add(roleId);
    const member = await guild.members.fetch({ user: userId });
    const read = deferred<unknown>();
    startTimer();
    guild.members.fetch.mockImplementationOnce(() => read.promise as never);
    await pass(shopRoleTimerLimits.settleAfterMs);
    expect((await press(offer)).notice.text).toContain('still being checked');
    read.resolve(member);
    await pass(0);
    expect(purchase()?.status).toBe('active');
    expect(roleCoins()).toEqual(['shop_role -1000']);
    expect(requests).toEqual([]);
  });
});

describe('the end of a timed role', () => {
  it('comes on time, once', async () => {
    startTimer();
    await buy();
    await pass(30 * day - 1);
    expect(held.get(userId)).toContain(roleId);
    await pass(1);
    expect(held.get(userId)).not.toContain(roleId);
    expect(purchase()?.status).toBe('ended');
    await pass(2 * day);
    expect(requests).toEqual([`PUT ${roleId}`, `DELETE ${roleId}`]);
    expect(balance()).toBe(9_000);
  });

  it('is caught up after the bot was offline', async () => {
    await buy();
    vi.setSystemTime(t0 + 40 * day);
    startTimer();
    await pass(0);
    expect(held.get(userId)).not.toContain(roleId);
    expect(purchase()?.status).toBe('ended');
  });

  it('never comes for a role bought for good', async () => {
    list(null);
    startTimer();
    await buy();
    await pass(3 * day);
    expect(requests).toEqual([`PUT ${roleId}`]);
    expect(cardText({ components: [view()] })).toContain('for good');
  });

  it('moves by a renewal, from the current end and once per press', async () => {
    startTimer();
    await buy();
    await pass(10 * day);
    const offer = offered();
    const results = await Promise.all([press(offer), press(offer)]);
    expect(results.filter(({ notice }) => notice.ok)).toHaveLength(1);
    expect(purchase()?.expiresAt).toBe(t0 + 60 * day);
    expect(balance()).toBe(8_000);
    await pass(20 * day);
    expect(held.get(userId)).toContain(roleId);
    await pass(30 * day);
    expect(held.get(userId)).not.toContain(roleId);
  });

  it('offers nothing after it until the timer ended the purchase, also without the role', async () => {
    await buy();
    held.get(userId)?.delete(roleId);
    expect(offered()).toBeDefined();
    vi.setSystemTime(t0 + 30 * day);
    expect(cardText({ components: [view()] })).toContain('Your time is up');
    expect(() => offered()).toThrow('Nothing to buy');
  });

  it('is not renewed once the time is up', async () => {
    await buy();
    const offer = offered();
    vi.setSystemTime(t0 + 30 * day);
    expect((await press(offer)).notice).toMatchObject({ ok: false });
    expect(balance()).toBe(9_000);
  });

  it('waits an hour between tries without Manage Roles, and tells staff once', async () => {
    startTimer();
    await buy();
    guild.members.me.permissions = new PermissionsBitField(0n);
    await pass(30 * day);
    const wakes = vi.getTimerCount();
    expect(wakes).toBe(1);
    await pass(5 * hour);
    expect(requests).toEqual([`PUT ${roleId}`]);
    const alerts = () =>
      vi.mocked(logConfig).mock.calls.filter(([, e]) => e.type === 'shop_role_expiry_blocked');
    expect(alerts()).toHaveLength(1);
    guild.members.me.permissions = new PermissionsBitField(PermissionFlagsBits.ManageRoles);
    await pass(hour);
    expect(held.get(userId)).not.toContain(roleId);
    expect(alerts()).toHaveLength(1);
  });

  it('is asked again later when Discord refuses or does not answer, not in a loop', async () => {
    startTimer();
    await buy();
    answer = () => discordError(RESTJSONErrorCodes.MissingPermissions, 403);
    await pass(30 * day + 30 * 60_000);
    expect(requests).toHaveLength(2);
    answer = () => {
      throw new Error('socket hang up');
    };
    await pass(hour);
    const tries = requests.length;
    expect(tries).toBeLessThanOrEqual(10);
    answer = noContent;
    await pass(hour);
    expect(purchase()?.status).toBe('ended');
  });

  it("leaves a role anti-nuke holds back alone until it isn't", async () => {
    startTimer();
    await buy();
    db.insert(antinukeQuarantineRoles)
      .values({ ...who, roleId, status: 'removed', createdAt: t0 })
      .run();
    await pass(30 * day + hour);
    expect(requests).toEqual([`PUT ${roleId}`]);
    db.delete(antinukeQuarantineRoles).run();
    await pass(hour);
    expect(held.get(userId)).not.toContain(roleId);
  });

  it('is settled without errors for someone who left or a deleted role', async () => {
    startTimer();
    await buy();
    held.delete(userId);
    answer = () => discordError(RESTJSONErrorCodes.UnknownMember, 404);
    await pass(30 * day);
    expect(purchase()?.status).toBe('ended');
    expect(container.logger.warn).not.toHaveBeenCalled();
    expect(roleCoins()).toEqual(['shop_role -1000']);
  });

  it('comes at once, without a refund, for a member who leaves', async () => {
    await buy();
    endPurchasesOf(db, who, Date.now());
    held.set(userId, new Set());
    expect(balance()).toBe(9_000);
    // Back again: nothing is given back, and the role can be bought anew.
    expect(await buy()).toMatchObject({ notice: { ok: true } });
  });
});

describe('roles other features use', () => {
  const uses: [string, () => void][] = [
    [
      'a giveaway winner role',
      () =>
        openGiveaway(db, guildId, '9', '8', 'Prize', '7', t0 + day, t0, { winnerRoleId: roleId }),
    ],
    [
      'the verification role',
      () => setJoinGate(db, guildId, { channelId: '9', roleId, messageId: '8' }, t0),
    ],
    ['the jackpot role', () => setJackpotRole(db, guildId, roleId, t0)],
    ['an auto-role', () => addAutoRole(db, guildId, roleId, 'bot', t0)],
    ['an always-role', () => addAlwaysRole(db, guildId, roleId, t0)],
    [
      'a ticket staff role',
      () => db.insert(ticketStaffRoles).values({ guildId, categoryId: 1, roleId }).run(),
    ],
    [
      'the giveaway manager role',
      () => setGiveawaySettings(db, guildId, { managerRoleId: roleId }, t0),
    ],
    [
      'a role on a role panel',
      () => addRolePanelRole(db, { guildId, panelId: 1, roleId, label: 'Pick me', emoji: null }),
    ],
  ];

  it.each(uses)('are not sold: %s', async (_name, use) => {
    const shown = offered();
    expect(cachedShopRoleProblem(db, guild as never, roleId)).toBeUndefined();
    use();
    expect(cachedShopRoleProblem(db, guild as never, roleId)).toContain("can't be a shop role");
    expect((await press(shown)).notice.text).toContain('Nothing was charged');
    expect(requests).toEqual([]);
  });

  it('refuse a sold role, and one still to be taken back', async () => {
    const refused = () => shopRoleTaken(db, guildId, roleId, 'an auto-role');
    expect(refused()).toContain('sold in the role shop');
    expect(
      gateRoleProblem(
        db,
        roleFacts(guild.roles.cache.get(roleId) as never),
        { highest: 10, canManageRoles: true },
        { highest: 9, isOwner: true },
      ),
    ).toContain('sold in the role shop');
    await buy();
    removeShopRole(db, guildId, roleId);
    expect(refused()).toContain('1 member still has');
    endPurchasesOf(db, who, t0);
    expect(refused()).toBeUndefined();
  });
});

describe('/settings shop and /shop', () => {
  const client = createClient(testEnv);
  beforeEach(async () => {
    container.db = db;
    if (!client.stores.get('interaction-handlers').get('shop-components'))
      await client.stores.load();
    container.db = db;
  });

  const staff = (options: Record<string, unknown>) =>
    makeChatInput(client, {
      commandName: 'settings',
      userId,
      guildId,
      guild,
      options: { role: guild.roles.cache.get(roleId), ...options },
    });
  const deps = () => ({ db, logger: container.logger });
  const said = (interaction: ReturnType<typeof makeChatInput>) =>
    cardText(interaction.editReply.mock.calls.at(-1)?.[0]);

  it('lists, reprices and removes a role', async () => {
    removeShopRole(db, guildId, roleId);
    const add = staff({ price: 2_000, duration: '2w' });
    await shopAddCommand(add as never, deps());
    expect(said(add)).toContain('for **2,000** coins, for 2 weeks');
    expect(shopRoleItemList(db, guildId)).toMatchObject([{ price: 2_000, durationMs: 14 * day }]);
    const change = staff({ price: 3_000 });
    await shopAddCommand(change as never, deps());
    expect(said(change)).toContain('now costs **3,000** coins, for good');
    const remove = staff({});
    await shopRemoveCommand(remove as never, deps());
    expect(shopRoleItemList(db, guildId)).toEqual([]);
    expect(vi.mocked(logConfig).mock.calls.map(([, event]) => event.type)).toEqual([
      'shop_role_set',
      'shop_role_set',
      'shop_role_removed',
    ]);
  });

  it.each([
    [
      'a moderator role',
      { permissions: { bitfield: PermissionFlagsBits.ManageGuild } },
      {},
      'moderator permissions',
    ],
    ['a role above the caller', { position: 9 }, {}, 'at or above your highest role'],
    ['a role above the bot', { position: 10 }, {}, ''],
    ['a time too short', {}, { duration: '5m' }, '`duration` is 1 hour'],
    ['a time that is not one', {}, { duration: 'soon' }, '`duration` is 1 hour'],
  ])('refuses %s', async (_what, change, options, text) => {
    removeShopRole(db, guildId, roleId);
    Object.assign(guild.roles.cache.get(roleId) as object, change);
    const add = staff({ price: 2_000, ...options });
    await shopAddCommand(add as never, deps());
    expect(said(add)).toContain(text);
    expect(shopRoleItemList(db, guildId)).toEqual([]);
  });

  it('refuses the shop role as the jackpot role', async () => {
    const set = {
      ...staff({}),
      member: {
        roles: { highest: { position: 9 } },
        permissions: new PermissionsBitField(PermissionsBitField.All),
      },
    };
    await jackpotSetCommand(set as never, deps());
    const reply = [...set.reply.mock.calls, ...set.editReply.mock.calls].flat()[0];
    expect(cardText(reply)).toContain('sold in the role shop');
  });

  it('answers the press before asking Discord, then shows the role as owned', async () => {
    const id = cardButtons({ components: [view()] }).find((value) => value.includes(':buy:'));
    const order: string[] = [];
    answer = () => {
      order.push('role');
      return noContent();
    };
    const interaction = {
      ...makeButton(client, { customId: id as string, userId, guildId }),
      guild,
      deferUpdate: vi.fn(async () => void order.push('defer')),
      editReply: vi.fn(async (_view: unknown) => undefined),
    };
    const handler = client.stores.get('interaction-handlers').get('shop-components');
    const parsed = await handler?.parse(interaction as never);
    await handler?.run(interaction as never, parsed?.unwrap());
    expect(order).toEqual(['defer', 'role']);
    const shown = interaction.editReply.mock.calls[0]?.[0];
    expect(cardText(shown)).toContain('You have');
    expect(cardText(shown)).toContain('Renewing makes it yours');
    expect(cardText(shown)).toContain('Balance: 9,000');
  });

  it('charges nothing when the press can no longer be answered', async () => {
    const id = cardButtons({ components: [view()] }).find((value) => value.includes(':buy:'));
    const interaction = {
      ...makeButton(client, { customId: id as string, userId, guildId }),
      guild,
      deferUpdate: vi.fn(async () => {
        throw new Error('Unknown interaction');
      }),
    };
    const handler = client.stores.get('interaction-handlers').get('shop-components');
    const parsed = await handler?.parse(interaction as never);
    await expect(handler?.run(interaction as never, parsed?.unwrap())).rejects.toThrow();
    expect(balance()).toBe(start);
    expect(requests).toEqual([]);
  });
});
