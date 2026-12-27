import { container } from '@sapphire/framework';
import * as fc from 'fast-check';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createClient } from '../src/client.js';
import type { Db } from '../src/db/index.js';
import { ledger, wallets } from '../src/db/schema.js';
import { setDailyReminder } from '../src/features/economy/daily-reminder.js';
import {
  bailout,
  bailoutAmount,
  claimBailout,
  claimDaily,
  credit,
  daily,
  dailyAmount,
  debit,
  findWallet,
  getOrCreateWallet,
  runClaim,
  streakState,
} from '../src/features/economy/index.js';
import { pendingReminders } from '../src/features/reminders/index.js';
import {
  buyStreakFreeze,
  decodeShopId,
  freezeOffer,
  ShopError,
  streakFreeze,
} from '../src/features/shop/index.js';
import { playerProfile } from '../src/features/stats/index.js';
import { cardButtons, cardText } from './support/card.js';
import { testDatabase } from './support/db.js';
import { testEnv } from './support/env.js';
import { makeButton, makeChatInput } from './support/interaction.js';
import { expectLedgerConsistent } from './support/ledger.js';

const DAY = 86_400_000;
const who = { guildId: '2', userId: '1' };
let db: Db;

beforeEach(() => {
  db = testDatabase();
  container.db = db;
});

const wallet = () => getOrCreateWallet(db, '2', '1', 0);
const fund = (amount: number) => credit(db, { ...who, amount, reason: 'admin_grant', now: 0 });
const giveFreeze = () => db.update(wallets).set({ streakFreeze: true }).run();

/** A streak of `length` whose last claim is in the last millisecond of UTC day 100. */
function streakOf(length: number, frozen: boolean) {
  for (let i = length - 1; i >= 0; i--) claimDaily(db, '2', '1', (101 - i) * DAY - 1);
  if (frozen) giveFreeze();
}

describe('the streak at every UTC boundary', () => {
  // The last claim is one millisecond before day 101 opens.
  it.each([
    // [now, holds a freeze, streak shown, next claim's streak, freeze left after it]
    ['just before the day ends', 101 * DAY - 1, false, 5, null, false],
    ['the next day opens', 101 * DAY, false, 5, 6, false],
    ['the next day opens, with a freeze', 101 * DAY, true, 5, 6, true],
    ['the next day ends', 102 * DAY - 1, false, 5, 6, false],
    ['the next day ends, with a freeze', 102 * DAY - 1, true, 5, 6, true],
    ['one day missed', 102 * DAY, false, 0, 1, false],
    ['one day missed, with a freeze', 102 * DAY, true, 5, 6, false],
    ['the last moment a freeze covers', 103 * DAY - 1, true, 5, 6, false],
    ['the last moment, without one', 103 * DAY - 1, false, 0, 1, false],
    ['two days missed, with a freeze', 103 * DAY, true, 0, 1, true],
    ['two days missed', 103 * DAY, false, 0, 1, false],
    ['a year missed, with a freeze', 465 * DAY, true, 0, 1, true],
  ])('%s', (_name, now, frozen, shown, next, freezeLeft) => {
    streakOf(5, frozen);
    expect(playerProfile(db, '2', '1', now)?.dailyStreak).toBe(shown);

    debit(db, { ...who, amount: wallet().balance, reason: 'bet', now });
    expect(claimBailout(db, '2', '1', now).amount).toBe(bailoutAmount(shown));
    // Only a claim uses the freeze.
    expect(wallet().streakFreeze).toBe(frozen);

    if (next === null) {
      expect(() => claimDaily(db, '2', '1', now)).toThrow('Already claimed');
      expect(wallet().streakFreeze).toBe(frozen);
      return;
    }
    const claim = claimDaily(db, '2', '1', now);
    expect(claim).toMatchObject({ streak: next, freezeUsed: frozen && !freezeLeft });
    expect(claim.amount).toBe(dailyAmount(next));
    expect(wallet().streakFreeze).toBe(freezeLeft);
    expectLedgerConsistent(db);
  });

  it('covers one missed day per freeze, not two in a row', () => {
    streakOf(5, true);
    expect(claimDaily(db, '2', '1', 102 * DAY).streak).toBe(6);
    expect(claimDaily(db, '2', '1', 104 * DAY)).toMatchObject({ streak: 1, freezeUsed: false });
  });

  it('shows, pays and advances the same streak at any time', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 5 * DAY }),
        fc.integer({ min: 0, max: 5 * DAY }),
        fc.integer({ min: 1, max: 12 }),
        fc.boolean(),
        (claimedAt, later, dailyStreak, frozen) => {
          const at = 100 * DAY + claimedAt;
          const now = at + later;
          const state = streakState({ dailyStreak, lastDailyAt: at, streakFreeze: frozen }, now);
          expect(state.next).toBe(state.live + 1);
          expect(state.claimedToday).toBe(now < state.nextAt);
          const missed = Math.floor(now / DAY) - Math.floor(at / DAY) - 1;
          expect(state.live > 0).toBe(missed <= 0 || (missed === 1 && frozen));
          expect(state.usesFreeze).toBe(missed === 1 && frozen);
        },
      ),
    );
  });

  it('says on the daily card that the freeze was used, and only then', () => {
    streakOf(5, true);
    const plain = runClaim('daily', db, '2', '1', 101 * DAY);
    expect(cardText({ components: ['card' in plain && plain.card] })).not.toContain('freeze');
    const saved = runClaim('daily', db, '2', '1', 103 * DAY);
    const text = cardText({ components: ['card' in saved && saved.card] });
    expect(text).toContain('streak 7 days');
    expect(text).toContain('streak freeze covered the day you missed');
  });

  it('reminds of the same deadline, adding the day a held freeze covers', () => {
    streakOf(5, true);
    const now = 101 * DAY - 1;
    const request = { ...who, server: 'Test', channelId: '3', messageId: '4' };
    setDailyReminder(db, request, now);
    const [text] = pendingReminders(db, '1').map((row) => row.text);
    expect(text).toContain(`Claim it before <t:${(102 * DAY) / 1000}:f> to keep your 5-day streak`);
    expect(text).toContain('Your streak freeze covers one missed day.');
  });
});

describe('the price', () => {
  it('is above what a saved streak brings back, assuming at most one bailout a day', () => {
    let worth = 0;
    for (let streak = 1; streak <= daily.streakCap; streak++) {
      worth += dailyAmount(daily.streakCap) - dailyAmount(streak);
      worth += bailoutAmount(daily.streakCap) - bailoutAmount(streak);
    }
    // The first of those bailouts can come before the claim, when a lost streak counts as none.
    worth += bailout.perStreakDay;
    expect(worth).toBe(2_125);
    expect(streakFreeze.price).toBeGreaterThan(worth);
    // Missing a day on purpose costs that day's claim on top, so doing it over and over loses.
    expect(streakFreeze.price).toBeGreaterThan(2 * dailyAmount(daily.streakCap));
  });

  it('is no coin loop: even with every bailout, freezes earn less than claiming daily', () => {
    /** Claims except on the days missed, and goes broke for each bailout, one every 30 minutes. */
    const play = (userId: string, misses: (day: number) => boolean) => {
      getOrCreateWallet(db, '2', userId, 0);
      const earned = { daily: 0, bailout: 0 };
      let bought = 0;
      for (let day = 0; day < 20; day++) {
        for (let at = day * DAY; at < (day + 1) * DAY; at += bailout.cooldownMs) {
          const mine = findWallet(db, '2', userId) as NonNullable<ReturnType<typeof findWallet>>;
          const player = { guildId: '2', userId };
          // Buys as late as it can: the day after the miss, just before the claim.
          if (at === day * DAY && day > 0 && misses(day - 1) && !mine.streakFreeze) {
            credit(db, { ...player, amount: streakFreeze.price, reason: 'admin_grant', now: at });
            buyStreakFreeze(db, player, freezeOffer(mine), at);
            bought++;
          }
          if (at === day * DAY && !misses(day)) {
            earned.daily += claimDaily(db, '2', userId, at).amount;
          }
          const amount = findWallet(db, '2', userId)?.balance ?? 0;
          if (amount > 0) debit(db, { ...player, amount, reason: 'admin_take', now: at });
          earned.bailout += claimBailout(db, '2', userId, at).amount;
        }
      }
      return { ...earned, bought };
    };
    const steady = play('8', () => false);
    const freezer = play('9', (day) => day > 7 && day % 2 === 0);
    expect(freezer.bought).toBe(6);
    // The streak was kept, so the bailouts pay the same; the missed claims and the price are lost.
    expect(freezer.bailout).toBe(steady.bailout);
    expect(freezer.daily).toBe(steady.daily - 6 * dailyAmount(daily.streakCap));
  });
});

describe('buying a freeze', () => {
  it('burns the price once, however often the button is pressed', () => {
    wallet();
    fund(10_000);
    const offer = freezeOffer(wallet());
    expect(buyStreakFreeze(db, who, offer, 5)).toBe(11_000 - streakFreeze.price);
    expect(() => buyStreakFreeze(db, who, offer, 5)).toThrow(ShopError);
    expect(wallet()).toMatchObject({ balance: 11_000 - streakFreeze.price, streakFreeze: true });
    expect(
      db
        .select()
        .from(ledger)
        .all()
        .filter((row) => row.reason === 'shop_freeze')
        .map((row) => row.delta),
    ).toEqual([-streakFreeze.price]);
    expectLedgerConsistent(db);
  });

  it('refuses a card from before the last freeze was used', () => {
    streakOf(5, false);
    fund(10_000);
    const old = freezeOffer(wallet());
    buyStreakFreeze(db, who, old, 101 * DAY);
    claimDaily(db, '2', '1', 102 * DAY);
    const { balance } = wallet();
    expect(() => buyStreakFreeze(db, who, old, 102 * DAY)).toThrow('changed');
    expect(wallet()).toMatchObject({ balance, streakFreeze: false });
  });

  it('refuses another price than the one shown, and an empty wallet', () => {
    const offer = freezeOffer(wallet());
    expect(() => buyStreakFreeze(db, who, { ...offer, price: 500 }, 1)).toThrow('changed');
    expect(() => buyStreakFreeze(db, who, offer, 1)).toThrow('Insufficient funds');
    expect(wallet()).toMatchObject({ balance: 1_000, streakFreeze: false });
  });
});

describe('/shop', () => {
  let client: ReturnType<typeof createClient>;
  beforeAll(async () => {
    client = createClient(testEnv);
    await client.stores.load();
  });

  async function press(customId: string, userId = '1') {
    const button = makeButton(client, { customId, userId });
    const handler = client.stores.get('interaction-handlers').get('shop-components');
    const parsed = await handler?.parse(button as never);
    expect(parsed?.isSome(), customId).toBe(true);
    await handler?.run(button as never, parsed?.unwrap());
    return button;
  }

  it('shows the price and what is left before the press that buys', async () => {
    wallet();
    fund(9_000);
    const command = makeChatInput(client, { commandName: 'shop', userId: '1' });
    const piece = client.stores.get('commands').get('shop');
    await piece?.chatInputRun?.(command as never, {} as never);
    const home = (command.reply.mock.calls as unknown[][])[0]?.[0];
    expect(cardText(home)).toContain('**10,000** coins');

    const page = await press(cardButtons(home).find((id) => id.includes(':freeze')) as string);
    const offered = page.update.mock.calls[0]?.[0];
    expect(cardText(offered)).toContain('Price **2,500** · balance after **7,500**');
    expect(findWallet(db, '2', '1')?.balance).toBe(10_000);

    const buy = cardButtons(offered).find((id) => decodeShopId(id)?.kind === 'buy') as string;
    const bought = await press(buy);
    expect(cardText(bought.update.mock.calls[0]?.[0])).toContain('Balance: 7,500');
    const again = await press(buy);
    expect(cardText(again.update.mock.calls[0]?.[0])).toContain('Nothing was charged');
    expect(findWallet(db, '2', '1')?.balance).toBe(7_500);
  });

  it("refuses someone else's press", async () => {
    wallet();
    fund(9_000);
    const { price, token } = freezeOffer(wallet());
    const button = await press(`sh:buy:1:freeze:${price}:${token}`, '7');
    expect(cardText(button.reply.mock.calls[0]?.[0])).toContain("isn't your shop card");
    expect(wallet().streakFreeze).toBe(false);
  });
});
