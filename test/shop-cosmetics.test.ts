import { container } from '@sapphire/framework';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createClient } from '../src/client.js';
import type { Db } from '../src/db/index.js';
import { cosmeticKinds, ledger, shopCosmetics } from '../src/db/schema.js';
import {
  bailout,
  bailoutAmount,
  credit,
  daily,
  findWallet,
  getOrCreateWallet,
  purgeWallet,
} from '../src/features/economy/index.js';
import {
  buyCosmetic,
  cosmeticOffer,
  cosmetics,
  decodeShopId,
  equippedLook,
  findCosmetic,
  minPrice,
  ownedCosmetics,
  shopCard,
  streakFreeze,
  wearCosmetic,
} from '../src/features/shop/index.js';
import { accents } from '../src/features/ui/index.js';
import { cardButtons, cardText } from './support/card.js';
import { testDatabase } from './support/db.js';
import { testEnv } from './support/env.js';
import { makeButton, makeChatInput, makeSelect } from './support/interaction.js';
import { expectLedgerConsistent } from './support/ledger.js';

const who = { guildId: '2', userId: '1' };
let db: Db;

beforeEach(() => {
  db = testDatabase();
  container.db = db;
  getOrCreateWallet(db, '2', '1', 0);
  credit(db, { ...who, amount: 99_000, reason: 'admin_grant', now: 0 });
});

function buy(id: string) {
  const item = findCosmetic(id);
  if (!item) throw new Error(`No ${id}`);
  return buyCosmetic(db, who, id, cosmeticOffer(item), 1);
}

describe('the catalogue', () => {
  it('has unique IDs that fit a custom ID, and at most one select menu of each kind', () => {
    const ids = cosmetics.map(({ id }) => id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const { id, kind } of cosmetics) {
      expect(id).toMatch(/^[a-z][a-z0-9-]{0,23}$/);
      expect(id.startsWith(`${kind}-`)).toBe(true);
    }
    for (const kind of cosmeticKinds) {
      expect(cosmetics.filter((item) => item.kind === kind).length).toBeLessThanOrEqual(25);
    }
  });

  it('costs 2,000 to 25,000 coins, with a few prestige items above 100,000', () => {
    const everyday = cosmetics.filter(({ price }) => price <= 100_000);
    for (const { id, price } of everyday) {
      expect(Number.isSafeInteger(price), id).toBe(true);
      expect(price, id).toBeGreaterThanOrEqual(2_000);
      expect(price, id).toBeLessThanOrEqual(25_000);
    }
    expect(cosmetics.length - everyday.length).toBeGreaterThanOrEqual(3);
    // One bailout must never buy anything.
    expect(minPrice).toBeGreaterThan(bailoutAmount(daily.streakCap));
    expect(streakFreeze.price).toBeGreaterThanOrEqual(minPrice);
    expect(bailout.belowBalance).toBeLessThan(minPrice);
  });

  it('has nothing that looks like staff, an official role or an error', () => {
    const official =
      /admin|\bmod|staff|owner|founder|official|verified|helper|support|manager|discord|tincazz|\bbot\b|team|partner|king|queen/i;
    for (const { id, name, emoji, color } of cosmetics) {
      expect(name, id).not.toMatch(official);
      if (emoji) expect('👑🛡️🔨⚒️🛠️🔧✅☑️✔️👮⭐🌟'.includes(emoji), id).toBe(false);
      if (color !== undefined) expect(color, id).not.toBe(accents.error);
    }
  });
});

describe('cosmetics', () => {
  it('are paid for once and worn at once', () => {
    expect(buy('badge-clover')).toBe(97_500);
    expect(() => buy('badge-clover')).toThrow('owned');
    expect(findWallet(db, '2', '1')?.balance).toBe(97_500);
    expect(equippedLook(db, '2', '1')).toEqual({ badge: '🍀' });
    expectLedgerConsistent(db);
  });

  it('refuse a price other than the one shown, one not sold, and too few coins', () => {
    const item = findCosmetic('badge-clover');
    if (!item) throw new Error('unreachable');
    const stale = { ...cosmeticOffer(item), price: item.price - 500 };
    expect(() => buyCosmetic(db, who, item.id, stale, 1)).toThrow('changed');
    expect(() => buyCosmetic(db, who, 'badge-gone', cosmeticOffer(item), 1)).toThrow('gone');
    expect(() => buy('title-living-legend')).toThrow('Insufficient funds');
    expect(ownedCosmetics(db, who).size).toBe(0);
    expect(findWallet(db, '2', '1')?.balance).toBe(100_000);
  });

  it('are worn one of each kind; the others stay owned', () => {
    buy('badge-clover');
    buy('badge-frog');
    buy('title-night-owl');
    buy('accent-mint');
    expect(equippedLook(db, '2', '1')).toEqual({
      badge: '🐸',
      title: 'Night Owl',
      accent: findCosmetic('accent-mint')?.color,
    });
    wearCosmetic(db, who, 'badge-clover', true);
    expect(equippedLook(db, '2', '1').badge).toBe('🍀');
    // An old card's Take off leaves the choice made since alone.
    wearCosmetic(db, who, 'badge-frog', false);
    expect(equippedLook(db, '2', '1').badge).toBe('🍀');
    wearCosmetic(db, who, 'badge-clover', false);
    expect(equippedLook(db, '2', '1').badge).toBeUndefined();
    expect(ownedCosmetics(db, who).size).toBe(4);
  });

  it('cannot be worn without buying them, and are one server only', () => {
    buy('badge-clover');
    expect(() => wearCosmetic(db, who, 'badge-frog', true)).toThrow('notOwned');
    expect(() => wearCosmetic(db, { ...who, guildId: '3' }, 'badge-clover', true)).toThrow(
      'notOwned',
    );
    expect(equippedLook(db, '3', '1')).toEqual({});
  });

  it('leave with the wallet', () => {
    buy('badge-clover');
    purgeWallet(db, '2', '1', 9);
    expect(db.select().from(shopCosmetics).all()).toEqual([]);
  });
});

describe('on the cards', () => {
  let client: ReturnType<typeof createClient>;
  beforeAll(async () => {
    client = createClient(testEnv);
    await client.stores.load();
  });

  async function run(commandName: string) {
    const interaction = makeChatInput(client, { commandName, userId: '1' });
    Object.assign(interaction.user, { displayAvatarURL: () => 'https://cdn.example/a.png' });
    await client.stores
      .get('commands')
      .get(commandName)
      ?.chatInputRun?.(interaction as never, {} as never);
    return (interaction.reply.mock.calls as unknown[][])[0]?.[0] as {
      components: { toJSON(): { accent_color?: number } }[];
    };
  }

  it.each(['balance', 'stats'])('/%s shows what is worn and ignores unknown IDs', async (name) => {
    buy('badge-clover');
    buy('title-night-owl');
    buy('accent-mint');
    let reply = await run(name);
    expect(cardText(reply)).toContain('<@1> 🍀 *Night Owl*');
    expect(reply.components[0]?.toJSON().accent_color).toBe(findCosmetic('accent-mint')?.color);

    // Bought in the past, no longer in the catalogue.
    db.delete(shopCosmetics).run();
    db.insert(shopCosmetics)
      .values(
        cosmeticKinds.map((kind) => ({
          ...who,
          itemId: `${kind}-retired`,
          kind,
          equipped: true,
          pricePaid: 1,
          boughtAt: 1,
        })),
      )
      .run();
    reply = await run(name);
    expect(cardText(reply)).toContain('<@1>');
    expect(cardText(reply)).not.toMatch(/undefined|retired|\*Night/);
    expect(reply.components[0]?.toJSON().accent_color).toBe(accents.brand);
  });

  it('picks, buys and takes off from the shop card, charging once', async () => {
    const handler = client.stores.get('interaction-handlers').get('shop-components');
    const use = async (interaction: ReturnType<typeof makeButton>) => {
      const parsed = await handler?.parse(interaction as never);
      expect(parsed?.isSome()).toBe(true);
      await handler?.run(interaction as never, parsed?.unwrap());
      return interaction.update.mock.calls[0]?.[0];
    };
    const find = (view: unknown, kind: string) =>
      cardButtons(view).find((id) => decodeShopId(id)?.kind === kind) as string;
    const press = (customId: string) => use(makeButton(client, { customId, userId: '1' }));

    const item = await use(
      makeSelect(client, { customId: 'sh:pick:1', userId: '1', values: ['title-dice-goblin'] }),
    );
    expect(cardText(item)).toContain('Price **8,000** · balance after **92,000**');
    const bought = await press(find(item, 'buy'));
    expect(cardText(bought)).toContain('Balance: 92,000');
    expect(cardText(await press(find(item, 'buy')))).toContain('You already have this');
    expect(cardText(await press(find(bought, 'off')))).toContain('You took it off');
    expect(equippedLook(db, '2', '1')).toEqual({});
    expect(
      db
        .select()
        .from(ledger)
        .all()
        .filter((row) => row.reason === 'shop_cosmetic').length,
    ).toBe(1);
  });

  it('draws every view of the shop within Discord limits', () => {
    for (const view of ['home', 'freeze', ...cosmeticKinds, ...cosmetics.map(({ id }) => id)]) {
      expect(() => shopCard(db, who, view, 1).toJSON(), view).not.toThrow();
    }
  });
});
