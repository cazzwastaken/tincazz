import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { closeDatabase, type Db } from '../src/db/index.js';
import {
  flipSides,
  flips,
  ledger,
  pots,
  rolls,
  shopCosmetics,
  shopRoleItems,
  shopRolePurchases,
  spins,
  wallets,
} from '../src/db/schema.js';
import { settleBotFlip, settleChallenge } from '../src/features/coinflip/index.js';
import { type DiceCall, settleRoll } from '../src/features/dice/index.js';
import {
  adminAdjust,
  bailout,
  cashback,
  chatReward,
  claimBailout,
  claimCollect,
  claimDaily,
  collect,
  creditGiveawayPrize,
  EconomyError,
  findWallet,
  gamblingReasons,
  getOrCreateWallet,
  purgeWallet,
  rewardChat,
  startingBalance,
  utcDay,
} from '../src/features/economy/index.js';
import { pot } from '../src/features/gamba/config.js';
import { InvalidBetError, settleSpin } from '../src/features/gamba/index.js';
import { maxPotWin, potContribution } from '../src/features/gamba/pot.js';
import { purgeGuild } from '../src/features/guilds/index.js';
import { markDeparted, markPresent, members } from '../src/features/members/index.js';
import {
  buyCosmetic,
  buyStreakFreeze,
  endPurchasesOf,
  findCosmetic,
  freezeOffer,
  latestPurchase,
  ownedCosmetics,
  ShopError,
  setShopRole,
  shopRoleItemList,
  streakFreeze,
  wearCosmetic,
} from '../src/features/shop/index.js';
import {
  activatePurchase,
  refundPurchase,
  renewPurchase,
  reservePurchase,
  roleOffer,
} from '../src/features/shop/role-purchase.js';
import { leaderboardPage, leaderboardRank } from '../src/features/stats/index.js';
import { testDatabase } from './support/db.js';
import { expectLedgerConsistent } from './support/ledger.js';

const guilds = ['1', '2'] as const;
const shopRole = '77';
const users = ['3', '4', '123456789012345678'] as const;
const who = fc.record({ guildId: fc.constantFrom(...guilds), userId: fc.constantFrom(...users) });

// One draw per reel from [0, 21): 0-17 are yt emojis, 18-19 python, 20 cpp. Bias toward triples.
const reels = fc.oneof(
  fc.tuple(fc.nat({ max: 20 }), fc.nat({ max: 20 }), fc.nat({ max: 20 })),
  fc.constantFrom([0, 0, 0], [18, 18, 18], [20, 20, 20], [20, 20, 0], [18, 19, 0]),
);

const betText = fc.oneof(
  fc.integer({ min: -10, max: 20_000 }).map(String),
  fc.constantFrom('all', 'half', 'ALL', '2.5k', '10k', '0.01k', '1e3', '', ' ', '9'.repeat(30)),
  fc.string({ unit: 'binary', maxLength: 12 }),
);

const sqlPayloads = [
  "'); DROP TABLE wallets;--",
  "' OR '1'='1",
  '"; DELETE FROM ledger; --',
  '%',
  '_',
  '\\',
  "''''",
  '1; ATTACH DATABASE ":memory:" AS x; --',
  'NULL',
  '\u0000',
  'a\u0000b',
];

const reason = fc.oneof(
  fc.constantFrom(...sqlPayloads),
  fc.string({ unit: 'grapheme', maxLength: 220 }),
  fc.constant('   '),
);

const adminAmount = fc.oneof(
  fc.integer({ min: 1, max: 1_000_000 }),
  fc.integer({ min: -5, max: 1_000_005 }),
  fc.constantFrom(0, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 2),
);

const giveawayAmount = fc.oneof(
  fc.integer({ min: 1, max: 1_000_000 }),
  fc.constantFrom(0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 2),
);

/** A sentinel a test throws to roll a draw's transaction back. */
class DrawFailed extends Error {}

/** Every dice call: the four named ones and the ten exact totals (7 is `seven`). */
const diceCalls: DiceCall[] = [
  { kind: 'high' },
  { kind: 'low' },
  { kind: 'seven' },
  { kind: 'doubles' },
  ...[2, 3, 4, 5, 6, 8, 9, 10, 11, 12].map((target) => ({ kind: 'exact' as const, target })),
];

/** Every way to spend in the shop. */
const shopOps = (buyer: typeof who) => [
  // `stale` presses an old card: another price, or another daily claim.
  fc.record({
    kind: fc.constant('buyFreeze' as const),
    who: buyer,
    stale: fc.constantFrom('no' as const, 'no' as const, 'price' as const, 'token' as const),
  }),
  fc.record({
    kind: fc.constant('buyCosmetic' as const),
    who: buyer,
    // Few enough that a second purchase of the same one comes up; one is not in the catalogue.
    item: fc.constantFrom('accent-rose', 'accent-mint', 'badge-clover', 'badge-unknown'),
    stale: fc.boolean(),
  }),
  fc.record({
    kind: fc.constant('wear' as const),
    who: buyer,
    item: fc.constantFrom('accent-rose', 'accent-mint', 'badge-clover', 'badge-unknown'),
    on: fc.boolean(),
  }),
  // The role shop: staff list or reprice, a member buys or renews, Discord answers, time runs out.
  fc.record({
    kind: fc.constant('listRole' as const),
    who: buyer,
    price: fc.constantFrom(500, 900),
    durationMs: fc.constantFrom(3_600_000, 86_400_000, null),
  }),
  fc.record({ kind: fc.constant('buyRole' as const), who: buyer, stale: fc.boolean() }),
  fc.record({ kind: fc.constant('settleRole' as const), who: buyer, given: fc.boolean() }),
  fc.record({ kind: fc.constant('endRole' as const), who: buyer }),
];

const op = fc.oneof(
  fc.record({ kind: fc.constant('wager' as const), who, reels, bet: betText }),
  fc.record({
    kind: fc.constant('diceRoll' as const),
    who,
    bet: betText,
    call: fc.constantFrom(...diceCalls),
    // One draw per die from [0, 6): draw d rolls a d + 1.
    draws: fc.tuple(fc.nat(5), fc.nat(5)),
  }),
  fc.record({
    kind: fc.constant('flipBot' as const),
    who,
    bet: betText,
    side: fc.constantFrom(...flipSides),
    draw: fc.constantFrom(0, 1),
  }),
  fc.record({
    kind: fc.constant('flipChallenge' as const),
    who,
    acceptorOffset: fc.integer({ min: 1, max: users.length - 1 }),
    mode: fc.constantFrom('challenge' as const, 'open' as const),
    bet: fc.integer({ min: 10, max: 10_000 }),
    side: fc.constantFrom(...flipSides),
    draw: fc.constantFrom(0, 1),
    // A small range, so repeats exercise ChallengeTakenError.
    message: fc.nat({ max: 5 }),
  }),
  fc.record({ kind: fc.constant('daily' as const), who }),
  fc.record({ kind: fc.constant('bailout' as const), who }),
  fc.record({ kind: fc.constant('collect' as const), who }),
  ...shopOps(who),
  fc.record({ kind: fc.constant('chat' as const), who }),
  fc.record({
    kind: fc.constant('admin' as const),
    who,
    action: fc.constantFrom('give' as const, 'take' as const),
    amount: adminAmount,
    reason,
  }),
  fc.record({
    kind: fc.constant('giveaway' as const),
    who,
    amount: giveawayAmount,
    giveawayId: fc.nat({ max: 50 }),
    // Paid inside a draw's transaction that then fails, so nothing may stay.
    rollback: fc.boolean(),
  }),
  fc.record({ kind: fc.constant('leave' as const), who }),
  fc.record({ kind: fc.constant('rejoin' as const), who }),
  fc.record({ kind: fc.constant('purge' as const) }),
  fc.record({ kind: fc.constant('purgeGuild' as const), guildId: fc.constantFrom(...guilds) }),
  fc.record({
    kind: fc.constant('wait' as const),
    ms: fc.oneof(
      fc.nat({ max: 120_000 }),
      fc.constantFrom(
        chatReward.cooldownMs,
        bailout.cooldownMs,
        3_600_000,
        86_400_000,
        members.graceMs,
      ),
      fc.nat({ max: 3 * 86_400_000 }),
    ),
  }),
);

type Op = typeof op extends fc.Arbitrary<infer T> ? T : never;

function draws(values: readonly number[]) {
  let index = 0;
  return () => values[index++ % values.length] as number;
}

/** Coins removed by wallet purges, per guild. */
type Removed = Map<string, number>;

/** Applies one op, adding the coins a wallet purge removed to `removed`. */
async function apply(db: Db, step: Op, now: number, removed: Removed): Promise<void> {
  if (step.kind === 'wait') return;
  if (step.kind === 'purge') {
    // As reconcileGuild would: every wallet departed for at least the grace period, in one transaction.
    db.transaction((tx) => {
      for (const w of tx.select().from(wallets).all()) {
        if (w.departedAt === null || now - w.departedAt < members.graceMs) continue;
        const coins = purgeWallet(tx, w.guildId, w.userId, now);
        removed.set(w.guildId, (removed.get(w.guildId) ?? 0) + coins);
      }
    });
    return;
  }
  if (step.kind === 'purgeGuild') {
    const others = (rows: { guildId: string | null }[]) =>
      rows.filter((row) => row.guildId !== step.guildId);
    const before = snapshot(db);
    purgeGuild(db, step.guildId);
    const after = snapshot(db);
    for (const [table, rows] of Object.entries(after)) {
      expect(
        rows.filter((row) => row.guildId === step.guildId),
        `the purged guild has no ${table} left`,
      ).toEqual([]);
    }
    // The model: that guild starts over (wallets, ledger and the pot back to the seed), the
    // others are untouched.
    removed.delete(step.guildId);
    expect(potAmount(db, step.guildId)).toBeUndefined();
    expect(Object.fromEntries(Object.entries(after).map(([k, v]) => [k, others(v)]))).toEqual(
      Object.fromEntries(Object.entries(before).map(([k, v]) => [k, others(v)])),
    );
    return;
  }
  const { guildId, userId } = step.who;
  switch (step.kind) {
    case 'leave':
      markDeparted(db, guildId, userId, now);
      return;
    case 'rejoin':
      markPresent(db, guildId, userId);
      return;
    case 'wager': {
      const potBefore = potAmount(db, guildId) ?? pot.seed;
      const { played } = await settleSpin(db, { guildId, userId, bet: step.bet }, now, {
        assignJackpotRole: async () => true,
        randomInt: draws(step.reels),
      });
      const before = potBefore + potContribution(played.bet);
      expect(played.potWon, 'a win takes at most its per-bet cap').toBeLessThanOrEqual(
        maxPotWin(played.bet, played.evaluation.tier),
      );
      if (played.evaluation.result !== 'jackpot') {
        // A rarer win pays from the excess over the seed: the pot loses exactly what was won.
        expect(played.potWon, 'a rare win takes at most the excess').toBeLessThanOrEqual(
          before - pot.seed,
        );
        expect(played.pot).toBe(before - played.potWon);
      }
      expect(potAmount(db, guildId)).toBe(played.pot);
      return;
    }
    case 'diceRoll': {
      const mark = ledgerMark(db);
      const potBefore = potAmount(db, guildId);
      const roll = settleRoll(
        db,
        { guildId, userId, bet: step.bet, call: step.call },
        now,
        draws(step.draws),
      );
      // Conservation counts the edge into the pot: the pot grows by exactly the roll's edge.
      expect(roll.pot, 'a roll adds its edge to the pot').toBe((potBefore ?? pot.seed) + roll.edge);
      expect(potAmount(db, guildId)).toBe(roll.pot);
      // Only the edge enters the pot, however the roll went: the player's net is payout - bet.
      expect(walletDelta(db, mark)).toBe(roll.payout - roll.bet);
      return;
    }
    case 'flipBot': {
      const mark = ledgerMark(db);
      const potBefore = potAmount(db, guildId) ?? pot.seed;
      const flip = settleBotFlip(
        db,
        { guildId, userId, bet: step.bet, side: step.side },
        now,
        draws([step.draw]),
      );
      const potGain = (potAmount(db, guildId) ?? pot.seed) - potBefore;
      // The bot's rake comes off a win; a loss adds nothing to the pot. Coins entering the pot are
      // exactly the rake the player paid out of the payout, never more.
      expect(potGain, 'the pot gains exactly the rake').toBe(flip.rake);
      expect(flip.rake, 'a loss is not raked').toBe(flip.won ? flip.rake : 0);
      const wallets = walletDelta(db, mark);
      expect(
        wallets + potGain,
        'the bot funds its side: wallets and pot net the bet on a win',
      ).toBe(flip.won ? flip.bet : -flip.bet);
      return;
    }
    case 'flipChallenge': {
      const mark = ledgerMark(db);
      const potBefore = potAmount(db, guildId) ?? pot.seed;
      settleChallenge(
        db,
        {
          guildId,
          messageId: `m${step.message}`,
          mode: step.mode,
          challengerId: userId,
          acceptorId: users[
            (users.indexOf(userId as never) + step.acceptorOffset) % users.length
          ] as string,
          bet: step.bet,
          challengerSide: step.side,
        },
        now,
        draws([step.draw]),
      );
      const potGain = (potAmount(db, guildId) ?? pot.seed) - potBefore;
      // Player against player is closed: coins leaving the wallets are exactly the coins entering
      // the pot.
      expect(walletDelta(db, mark) + potGain, 'a challenge conserves coins').toBe(0);
      return;
    }
    case 'daily': {
      const before = findWallet(db, guildId, userId);
      const missed =
        before?.lastDailyAt == null ? undefined : utcDay(now) - utcDay(before.lastDailyAt) - 1;
      const claim = claimDaily(db, guildId, userId, now);
      const saves = missed === 1 && before?.streakFreeze === true;
      expect(claim.freezeUsed, 'a freeze is used for exactly one missed day').toBe(saves);
      expect(claim.streak).toBe(missed === 0 || saves ? (before?.dailyStreak ?? 0) + 1 : 1);
      expect(findWallet(db, guildId, userId)?.streakFreeze).toBe(
        before?.streakFreeze === true && !saves,
      );
      return;
    }
    case 'buyCosmetic': {
      const buyer = { guildId, userId };
      const before = findWallet(db, guildId, userId)?.balance ?? startingBalance;
      const had = ownedCosmetics(db, buyer);
      const price = findCosmetic(step.item)?.price ?? 1;
      const shown = { price: step.stale ? price + 1 : price, token: '0' };
      const balance = buyCosmetic(db, buyer, step.item, shown, now);
      expect(step.stale, 'an old price never buys').toBe(false);
      expect(had.has(step.item), 'a cosmetic is bought once').toBe(false);
      expect(balance).toBe(before - price);
      expect(ownedCosmetics(db, buyer).get(step.item)).toBe(true);
      return;
    }
    case 'listRole': {
      const { price, durationMs } = step;
      setShopRole(db, { guildId, roleId: shopRole, price, durationMs }, now);
      return;
    }
    case 'buyRole': {
      const buyer = { guildId, userId };
      const item = shopRoleItemList(db, guildId)[0];
      if (!item) return;
      const latest = latestPurchase(db, buyer, shopRole);
      const renews = latest?.status === 'active';
      const offer = roleOffer(item, latest, renews ? 'renew' : 'buy');
      const shown = step.stale ? { ...offer, price: offer.price - 1 } : offer;
      const before = findWallet(db, guildId, userId)?.balance ?? startingBalance;
      const paid = (renews ? renewPurchase : reservePurchase)(db, buyer, item.id, shown, now);
      expect(step.stale, 'an old price never buys').toBe(false);
      expect(latest?.status, 'a purchase waiting for Discord blocks another').not.toBe('pending');
      expect(paid.balance).toBe(before - item.price);
      if (renews) expect(paid.purchase.id).toBe(latest.id);
      // The same press again, from another device or a double click.
      expect(() =>
        (renews ? renewPurchase : reservePurchase)(db, buyer, item.id, shown, now),
      ).toThrow(ShopError);
      return;
    }
    case 'settleRole': {
      const latest = latestPurchase(db, { guildId, userId }, shopRole);
      if (!latest) return;
      const pending = latest.status === 'pending';
      const before = findWallet(db, guildId, userId)?.balance ?? 0;
      const settled = step.given
        ? activatePurchase(db, latest.id, now)
        : refundPurchase(db, latest.id, now);
      expect(settled !== undefined, 'only a waiting purchase is settled').toBe(pending);
      expect(activatePurchase(db, latest.id, now), 'settled once').toBeUndefined();
      expect(refundPurchase(db, latest.id, now), 'paid back once').toBeUndefined();
      expect(findWallet(db, guildId, userId)?.balance).toBe(
        before + (pending && !step.given ? latest.price : 0),
      );
      return;
    }
    case 'endRole': {
      endPurchasesOf(db, { guildId, userId }, now);
      expect(latestPurchase(db, { guildId, userId }, shopRole)?.status).not.toBe('active');
      return;
    }
    case 'wear': {
      const buyer = { guildId, userId };
      const had = ownedCosmetics(db, buyer);
      wearCosmetic(db, buyer, step.item, step.on);
      expect(had.has(step.item), 'only owned cosmetics are worn').toBe(true);
      expect(ownedCosmetics(db, buyer).get(step.item)).toBe(step.on);
      return;
    }
    case 'buyFreeze': {
      const before = findWallet(db, guildId, userId);
      const offer = freezeOffer(
        before ?? { dailyStreak: 0, lastDailyAt: null, streakFreeze: false },
      );
      const shown = {
        price: step.stale === 'price' ? offer.price - 1 : offer.price,
        token: step.stale === 'token' ? `${offer.token}x` : offer.token,
      };
      const balance = buyStreakFreeze(db, { guildId, userId }, shown, now);
      expect(step.stale, 'an old card never buys').toBe('no');
      expect(before?.streakFreeze ?? false, 'one freeze at a time').toBe(false);
      expect(balance).toBe((before?.balance ?? startingBalance) - streakFreeze.price);
      expect(findWallet(db, guildId, userId)).toMatchObject({ balance, streakFreeze: true });
      return;
    }
    case 'bailout':
      claimBailout(db, guildId, userId, now);
      return;
    case 'collect':
      claimCollect(db, guildId, userId, now);
      return;
    case 'chat':
      rewardChat(db, guildId, userId, now);
      return;
    case 'admin':
      adminAdjust(db, { guildId, userId, actorId: '9', ...step, now });
      return;
    case 'giveaway': {
      const prize = { guildId, userId, amount: step.amount, giveawayId: step.giveawayId, now };
      if (step.rollback) {
        const before = snapshot(db);
        expect(() =>
          db.transaction((tx) => {
            creditGiveawayPrize(tx, prize);
            throw new DrawFailed();
          }),
        ).toThrow(validGiveawayAmount(step.amount) ? DrawFailed : RangeError);
        expect(snapshot(db), 'a rolled back draw pays nothing').toEqual(before);
        return;
      }
      const mark = ledgerMark(db);
      const walletBefore = findWallet(db, guildId, userId);
      const balance = creditGiveawayPrize(db, prize);
      // A minted prize: the winner gains exactly the coins, with one row pointing at the giveaway.
      expect(walletDelta(db, mark)).toBe(step.amount);
      const rows = db
        .select()
        .from(ledger)
        .all()
        .filter((row) => row.id > mark && row.reason !== 'start');
      expect(rows).toMatchObject([
        { reason: 'giveaway', delta: step.amount, ref: step.giveawayId, balanceAfter: balance },
      ]);
      // Not a faucet: no cooldown, streak or departure moves.
      const after = findWallet(db, guildId, userId);
      const { balance: _was, ...restBefore } = walletBefore ?? {
        balance: 0,
        dailyStreak: 0,
        streakFreeze: false,
        lastDailyAt: null,
        lastBailoutAt: null,
        lastChatRewardAt: null,
        lastCollectAt: null,
        departedAt: null,
        createdAt: now,
        guildId,
        userId,
      };
      const { balance: _is, ...restAfter } = after ?? { balance: 0 };
      expect(restAfter, 'a prize touches no cooldown').toEqual(restBefore);
      expect(after?.balance).toBe(balance);
      return;
    }
  }
}

function validGiveawayAmount(amount: number): boolean {
  return Number.isSafeInteger(amount) && amount > 0;
}

/** The highest ledger id, to measure what a settle moved afterwards. */
function ledgerMark(db: Db): number {
  return db
    .select()
    .from(ledger)
    .all()
    .reduce((max, row) => Math.max(max, row.id), 0);
}

/** Net coins the wallets gained from ledger rows after `mark`, ignoring wallet-creation grants. */
function walletDelta(db: Db, mark: number): number {
  return db
    .select()
    .from(ledger)
    .all()
    .filter((row) => row.id > mark && row.reason !== 'start')
    .reduce((sum, row) => sum + row.delta, 0);
}

function potAmount(db: Db, guildId: string): number | undefined {
  return db
    .select()
    .from(pots)
    .all()
    .find((row) => row.guildId === guildId)?.amount;
}

function snapshot(db: Db) {
  return {
    wallets: db.select().from(wallets).all(),
    shopCosmetics: db.select().from(shopCosmetics).all(),
    shopRoleItems: db.select().from(shopRoleItems).all(),
    shopRolePurchases: db.select().from(shopRolePurchases).all(),
    // `start` rows belong to wallet creation, which a rejected bet may leave behind (see below).
    ledger: db
      .select()
      .from(ledger)
      .all()
      .filter((row) => row.reason !== 'start'),
    spins: db.select().from(spins).all(),
    flips: db.select().from(flips).all(),
    rolls: db.select().from(rolls).all(),
    pots: db.select().from(pots).all(),
  };
}

/** Expected failures; anything else (a plain Error, a RangeError from the ledger) is a bug. */
function isExpectedFailure(step: Op, error: unknown): boolean {
  if (error instanceof EconomyError || error instanceof InvalidBetError) return true;
  if (step.kind === 'giveaway') {
    return error instanceof RangeError && !validGiveawayAmount(step.amount);
  }
  return step.kind === 'admin' && error instanceof RangeError;
}

function expectInvariants(db: Db): void {
  expectLedgerConsistent(db);
  const allWallets = db.select().from(wallets).all();
  const allLedger = db.select().from(ledger).all();
  const total = (list: number[]) => list.reduce((sum, n) => sum + n, 0);
  expect(total(allWallets.map((w) => w.balance)), 'wallets sum to the ledger sum').toBe(
    total(allLedger.map((row) => row.delta)),
  );
  expect(
    allLedger.filter((row) => row.reason === 'pruned'),
    'a purge deletes the ledger instead of writing to it',
  ).toEqual([]);
  for (const wallet of allWallets.filter((w) => w.departedAt !== null)) {
    const { guildId, userId } = wallet;
    expect(
      leaderboardPage(db, guildId, 'coins', 0).rows.some((row) => row.userId === userId),
      'a departed wallet is off the board',
    ).toBe(false);
    expect(leaderboardRank(db, guildId, 'coins', userId)).toBeUndefined();
  }
  for (const wallet of db.select().from(wallets).all()) {
    expect(Number.isSafeInteger(wallet.balance)).toBe(true);
    expect(wallet.balance).toBeGreaterThanOrEqual(0);
  }
  for (const row of db.select().from(ledger).all()) {
    expect(Number.isSafeInteger(row.delta)).toBe(true);
    expect(row.delta).not.toBe(0);
  }
  const ledgerRows = db.select().from(ledger).all();
  for (const row of db.select().from(flips).all()) {
    // Player flips always rake; the bot rakes a win only, so a lost bot flip has none.
    expect(row.rake).toBeGreaterThanOrEqual(row.mode === 'bot' && row.winnerId === null ? 0 : 1);
    expect(row.rake).toBeLessThanOrEqual(row.bet);
    const mine = ledgerRows.filter(
      (entry) =>
        (entry.reason === 'flip_bet' || entry.reason === 'flip_win') && entry.ref === row.id,
    );
    expect(
      mine.some((entry) => entry.reason === 'flip_bet'),
      'every flip has a stake row',
    ).toBe(true);
    // Coins only leave a flip as the rake (and, against the bot, the bot's side of the pool).
    const net = mine.reduce((sum, entry) => sum + entry.delta, 0);
    if (row.mode === 'bot') {
      expect(net, 'a bot flip nets bet - rake on a win and -bet on a loss').toBe(
        row.winnerId === null ? -row.bet : row.bet - row.rake,
      );
    } else {
      expect(net, 'a player flip loses exactly the rake').toBe(-row.rake);
    }
  }
  for (const row of db.select().from(rolls).all()) {
    expect(row.edge).toBeGreaterThanOrEqual(0);
    expect(row.edge).toBeLessThanOrEqual(row.bet);
    const mine = ledgerRows
      .filter(
        (entry) =>
          (entry.reason === 'dice_bet' || entry.reason === 'dice_win') && entry.ref === row.id,
      )
      .map(({ reason, delta }) => ({ reason, delta }));
    expect(mine, 'a roll has one stake row and, iff won, one win row').toEqual(
      row.won === 1
        ? [
            { reason: 'dice_bet', delta: -row.bet },
            { reason: 'dice_win', delta: row.payout },
          ]
        : [{ reason: 'dice_bet', delta: -row.bet }],
    );
    if (row.won === 0) expect(row.payout).toBe(0);
  }
  for (const row of db.select().from(pots).all()) {
    expect(row.amount).toBeGreaterThanOrEqual(pot.seed);
  }
  for (const row of ledgerRows.filter((entry) => entry.reason === 'shop_freeze')) {
    expect(row.delta, 'a freeze burns its whole price').toBe(-streakFreeze.price);
  }
  // Every cosmetic owned was paid for once, in full, and one of a kind is worn.
  const owned = db.select().from(shopCosmetics).all();
  const key = (row: { guildId: string; userId: string }, item: string | null, amount: number) =>
    `${row.guildId}/${row.userId}/${item}/${amount}`;
  expect(owned.map((row) => key(row, row.itemId, -row.pricePaid)).sort()).toEqual(
    ledgerRows
      .filter((row) => row.reason === 'shop_cosmetic')
      .map((row) => key(row, row.note, row.delta))
      .sort(),
  );
  const purchases = db.select().from(shopRolePurchases).all();
  const roleRows = ledgerRows.filter((row) => row.reason.startsWith('shop_role'));
  for (const { id, status, price } of purchases) {
    const mine = roleRows.filter((row) => row.ref === id);
    const refunds = mine.filter((row) => row.reason === 'shop_role_refund');
    const paid = mine.filter((row) => row.reason === 'shop_role');
    expect(
      refunds.map((row) => row.delta),
      'a refunded purchase is paid back once, in full, and no other',
    ).toEqual(status === 'refunded' ? [price] : []);
    expect(paid.length, 'a purchase was paid for').toBeGreaterThanOrEqual(1);
    if (status === 'pending' || status === 'refunded') expect(paid.length).toBe(1);
  }
  expect(
    roleRows.every((row) => purchases.some(({ id }) => id === row.ref)),
    'role coins name their purchase',
  ).toBe(true);
  const worn = owned.filter((row) => row.equipped).map((row) => key(row, row.kind, 0));
  expect(new Set(worn).size, 'one of a kind is worn').toBe(worn.length);
  for (const row of ledgerRows.filter((entry) => entry.reason === 'giveaway')) {
    expect(row.delta, 'a giveaway prize only credits').toBeGreaterThan(0);
    expect(row.ref, 'a giveaway prize names its giveaway').not.toBeNull();
  }
}

/** Claims and rewards are never paid faster than their cooldowns allow. */
function expectCooldownsHeld(db: Db): void {
  const rows = db.select().from(ledger).all();
  for (const guildId of guilds) {
    for (const userId of users) {
      const mine = rows.filter((row) => row.guildId === guildId && row.userId === userId);
      const times = (reason: string) =>
        mine.filter((row) => row.reason === reason).map((row) => row.createdAt);
      const days = times('daily').map(utcDay);
      expect(new Set(days).size, 'one daily per UTC day').toBe(days.length);
      const gaps = (list: number[]) => list.slice(1).map((time, i) => time - (list[i] as number));
      for (const gap of gaps(times('bailout'))) {
        expect(gap).toBeGreaterThanOrEqual(bailout.cooldownMs);
      }
      for (const row of mine.filter((entry) => entry.reason === 'cashback')) {
        const day = utcDay(row.createdAt) - 1;
        const gambling = mine.filter(
          (entry) =>
            utcDay(entry.createdAt) === day &&
            (gamblingReasons as readonly string[]).includes(entry.reason),
        );
        const net = gambling.reduce((sum, entry) => sum + entry.delta, 0);
        const staked = gambling
          .filter((entry) => ['bet', 'flip_bet', 'dice_bet'].includes(entry.reason))
          .reduce((sum, entry) => sum - entry.delta, 0);
        expect(row.delta, "cashback matches yesterday's losses and stakes").toBe(
          Math.min(
            cashback.max,
            Math.floor((-net * cashback.percent) / 100),
            Math.floor((staked * cashback.stakeShareBps) / 10_000),
          ),
        );
        expect(
          mine.some((entry) => entry.reason === 'daily' && entry.createdAt === row.createdAt),
          'cashback only comes with a daily',
        ).toBe(true);
      }
      const collects = mine.filter((row) => row.reason === 'collect');
      for (const row of collects) {
        expect(row.delta % collect.perHour, 'collect pays whole hours').toBe(0);
        expect(row.delta).toBeLessThanOrEqual(collect.perHour * collect.maxHours);
      }
      const collected = collects.reduce((sum, row) => sum + row.delta, 0);
      const created = mine.find((row) => row.reason === 'start')?.createdAt;
      const last = collects.at(-1)?.createdAt;
      if (created !== undefined && last !== undefined) {
        expect(collected, 'collect never pays ahead of the clock').toBeLessThanOrEqual(
          Math.floor((last - created) / 3_600_000) * collect.perHour,
        );
      }
      for (const gap of gaps(times('chat'))) {
        expect(gap).toBeGreaterThanOrEqual(chatReward.cooldownMs);
      }
    }
  }
}

/** Plays the steps on a fresh database, checking every invariant after each. */
async function play(start: number, steps: Op[]): Promise<void> {
  // A copy of a migrated database: migrating for each of the runs made this test slow
  // enough to time out on a loaded machine.
  const db = testDatabase();
  try {
    let now = start;
    const removed: Removed = new Map();
    for (const step of steps) {
      if (step.kind === 'wait') {
        now += step.ms;
        continue;
      }
      if (step.kind === 'purge' || step.kind === 'purgeGuild') {
        await apply(db, step, now, removed);
        expectInvariants(db);
        continue;
      }
      const before = snapshot(db);
      const existed = findWallet(db, step.who.guildId, step.who.userId) !== undefined;
      try {
        await apply(db, step, now, removed);
      } catch (error) {
        if (!isExpectedFailure(step, error)) throw error;
        const after = snapshot(db);
        if (
          (step.kind === 'wager' ||
            step.kind === 'flipBot' ||
            step.kind === 'diceRoll' ||
            step.kind === 'collect') &&
          !existed
        ) {
          // settleSpin, settleBotFlip and settleRoll open the wallet before reading the bet,
          // claimCollect so that it starts accruing; that is all they may leave.
          // settleChallenge is fully atomic.
          const created = findWallet(db, step.who.guildId, step.who.userId);
          expect(created?.balance).toBe(startingBalance);
          after.wallets = after.wallets.filter(
            (w) => !(w.guildId === step.who.guildId && w.userId === step.who.userId),
          );
        }
        expect(after, `a failed ${step.kind} changed nothing`).toEqual(before);
      }
      expectInvariants(db);
    }
    expectCooldownsHeld(db);
  } finally {
    closeDatabase(db);
  }
}

describe('economy fuzz', () => {
  it('keeps every wallet consistent and non-negative under random play', async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 2_000_000_000_000 }),
        fc.array(op, { minLength: 1, maxLength: 50 }),
        play,
      ),
      { numRuns: 200 },
    );
  }, 30_000);

  it('never charges twice, below zero or for an old card in the shop', async () => {
    // One member with the coins to buy: the run above rarely gets past the prices.
    const buyer = fc.record({
      guildId: fc.constant(guilds[0]),
      userId: fc.constant(users[0]),
    });
    const shopOp = fc.oneof(
      ...shopOps(buyer),
      fc.record({ kind: fc.constant('daily' as const), who: buyer }),
      fc.record({
        kind: fc.constant('admin' as const),
        who: buyer,
        action: fc.constant('give' as const),
        amount: fc.integer({ min: 1, max: 6_000 }),
        reason: fc.constant('fuzz'),
      }),
      fc.record({ kind: fc.constant('wait' as const), ms: fc.nat({ max: 259_200_000 }) }),
    );
    await fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 2_000_000_000_000 }),
        fc.array(shopOp, { minLength: 10, maxLength: 50 }),
        play,
      ),
      { numRuns: 50 },
    );
  }, 30_000);

  it('stores moderator reasons verbatim, whatever SQL they contain', async () => {
    const db = testDatabase();
    const tables = () =>
      db.$client.prepare("select name from sqlite_master where type = 'table' order by name").all();
    const before = tables();
    await fc.assert(
      fc.property(
        fc.oneof(fc.constantFrom(...sqlPayloads), fc.string({ unit: 'grapheme', maxLength: 200 })),
        (text) => {
          const note = text.trim();
          fc.pre(note.length >= 1 && note.length <= 200);
          adminAdjust(db, {
            guildId: '1',
            userId: '3',
            actorId: '9',
            action: 'give',
            amount: 1,
            reason: text,
            now: 1,
          });
          const last = db.$client
            .prepare('select note from ledger order by id desc limit 1')
            .pluck()
            .get();
          expect(last).toBe(note);
        },
      ),
      { numRuns: 500 },
    );
    expect(tables()).toEqual(before);
    expectLedgerConsistent(db);
  });

  it('treats hostile guild and user ids as plain values in every query', async () => {
    const hostile = fc.oneof(
      fc.constantFrom(...sqlPayloads),
      fc.string({ unit: 'grapheme', minLength: 1, maxLength: 40 }),
    );
    const db = testDatabase();
    try {
      await fc.assert(
        fc.property(hostile, hostile, (guildId, userId) => {
          // Restore the initial state between samples without rerunning every migration.
          db.$client.exec('savepoint fuzz_ids');
          try {
            const tables = db.$client.prepare(
              "select name from sqlite_master where type = 'table'",
            );
            const before = tables.all();
            const wallet = getOrCreateWallet(db, guildId, userId, 1);
            expect(wallet).toMatchObject({ guildId, userId, balance: startingBalance });
            expect(findWallet(db, guildId, userId)).toEqual(wallet);
            expect(leaderboardRank(db, guildId, 'coins', userId)?.value).toBe(startingBalance);
            const board = leaderboardPage(db, guildId, 'coins', 0);
            expect(board.rows).toEqual([{ userId, value: startingBalance, rank: 1 }]);
            expect(tables.all()).toEqual(before);
            expectLedgerConsistent(db);
          } finally {
            db.$client.exec('rollback to fuzz_ids; release fuzz_ids');
          }
        }),
        { numRuns: 300 },
      );
    } finally {
      closeDatabase(db);
    }
  });
});
