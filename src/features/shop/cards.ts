import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  type ContainerBuilder,
  StringSelectMenuBuilder,
} from 'discord.js';
import type { Db } from '../../db/index.js';
import { type CosmeticKind, cosmeticKinds } from '../../db/schema.js';
import { getOrCreateWallet, streakState, type Wallet } from '../economy/index.js';
import { accents, card, coins } from '../ui/index.js';
import { type Cosmetic, cosmeticLabel, cosmetics, findCosmetic } from './catalogue.js';
import { streakFreeze } from './config.js';
import { cosmeticOffer, ownedCosmetics } from './cosmetics.js';
import { encodeShopId } from './custom-ids.js';
import { freezeOffer } from './freeze.js';
import type { Buyer, Offer } from './offer.js';

export const notYourShop = "This isn't your shop card. Use `/shop` to get your own.";

/** What a press led to, shown above the view it leaves the buyer on. */
export interface ShopNotice {
  text: string;
  ok: boolean;
}

const kindNames: Record<CosmeticKind, { page: string; one: string }> = {
  accent: { page: '🎨 Accent colours', one: 'Accent colour' },
  title: { page: '🏷️ Titles', one: 'Title' },
  badge: { page: '✨ Badges', one: 'Badge' },
};

const openButton = (userId: string, view: string, label: string) =>
  new ButtonBuilder()
    .setCustomId(encodeShopId({ kind: 'open', userId, view }))
    .setLabel(label)
    .setStyle(ButtonStyle.Secondary);

/** The second press: it names the price, and the line above it the balance it leaves. */
function buyButton(userId: string, view: string, offer: Offer, balance: number) {
  return new ButtonBuilder()
    .setCustomId(encodeShopId({ kind: 'buy', userId, view, ...offer }))
    .setLabel(`Buy for ${coins(offer.price)}`)
    .setStyle(ButtonStyle.Primary)
    .setDisabled(balance < offer.price);
}

const afterLine = (balance: number, price: number) =>
  balance >= price
    ? `Price **${coins(price)}** · balance after **${coins(balance - price)}**`
    : `Price **${coins(price)}** · you need ${coins(price - balance)} more`;

const row = (...buttons: ButtonBuilder[]) =>
  new ActionRowBuilder<ButtonBuilder>().addComponents(...buttons);

interface PageContext {
  db: Db;
  wallet: Wallet;
  now: number;
  /** A card in the notice's colour, or `accent`, with the notice on top. */
  page(lines: string[], accent?: number): ContainerBuilder;
}

function homePage({ wallet, page }: PageContext) {
  const { userId } = wallet;
  return page([
    '## Shop',
    `<@${userId}> has **${coins(wallet.balance)}** coins`,
    `**❄️ Streak freeze** · ${coins(streakFreeze.price)}${wallet.streakFreeze ? ' · you have one' : ''}\nKeeps your daily streak when you miss a day.`,
    '**🎨 Accent colours, 🏷️ titles and ✨ badges**\nShown on your `/balance` and `/stats` in this server.',
    '-# Coins spent here are gone. Pick something to see its price and what you would have left.',
  ]).addActionRowComponents(
    row(
      openButton(userId, 'freeze', 'Streak freeze'),
      openButton(userId, 'accent', 'Accents'),
      openButton(userId, 'title', 'Titles'),
      openButton(userId, 'badge', 'Badges'),
    ),
  );
}

function freezePage({ wallet, now, page }: PageContext) {
  const { userId, balance } = wallet;
  const { live, usesFreeze } = streakState(wallet, now);
  const offer = freezeOffer(wallet);
  const lines = [
    '## ❄️ Streak freeze',
    'Miss one UTC day of `/daily` and your next claim uses the freeze to keep your streak. Miss more and the streak starts over, but you keep the freeze.',
    `Your daily streak: **${live} ${live === 1 ? 'day' : 'days'}**`,
  ];
  const back = openButton(userId, 'home', 'Back');
  if (wallet.streakFreeze) {
    lines.push(
      usesFreeze
        ? 'You missed yesterday: **claim `/daily` today** and your freeze keeps the streak.'
        : '**You have a freeze.** You can hold one at a time.',
    );
    return page(lines).addActionRowComponents(row(back));
  }
  lines.push(afterLine(balance, offer.price));
  return page(lines).addActionRowComponents(row(buyButton(userId, 'freeze', offer, balance), back));
}

function cosmeticsPage({ db, wallet, page }: PageContext, kind: CosmeticKind) {
  const { userId } = wallet;
  const owned = ownedCosmetics(db, wallet);
  const items = cosmetics.filter((item) => item.kind === kind);
  const state = ({ id, price }: Cosmetic) => {
    const equipped = owned.get(id);
    if (equipped === undefined) return `${coins(price)} coins`;
    return equipped ? 'wearing it' : 'yours';
  };
  const select = new StringSelectMenuBuilder()
    .setCustomId(encodeShopId({ kind: 'pick', userId }))
    .setPlaceholder('Pick one to see it')
    .addOptions(
      items.map((item) => ({
        label: item.name,
        value: item.id,
        description: state(item),
        ...(item.emoji ? { emoji: { name: item.emoji } } : {}),
      })),
    );
  return page([
    `## ${kindNames[kind].page}`,
    items.map((item) => `${cosmeticLabel(item)} · ${state(item)}`).join('\n'),
    `-# You have ${coins(wallet.balance)} coins. Bought once, yours in this server; wear one at a time.`,
  ])
    .addActionRowComponents(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(select))
    .addActionRowComponents(row(openButton(userId, 'home', 'Back')));
}

function cosmeticPage({ db, wallet, page }: PageContext, item: Cosmetic) {
  const { userId, balance } = wallet;
  const equipped = ownedCosmetics(db, wallet).get(item.id);
  const lines = [
    `## ${cosmeticLabel(item)}`,
    `${kindNames[item.kind].one} for \`/balance\` and \`/stats\``,
  ];
  if (item.kind === 'accent') lines.push('The bar on the left of this card is the colour.');
  const back = openButton(userId, item.kind, 'Back');
  if (equipped === undefined) {
    const offer = cosmeticOffer(item);
    lines.push(afterLine(balance, offer.price));
    return page(lines, item.color).addActionRowComponents(
      row(buyButton(userId, item.id, offer, balance), back),
    );
  }
  lines.push(equipped ? '**You are wearing it.**' : '**It is yours.**');
  const wear = new ButtonBuilder()
    .setCustomId(encodeShopId({ kind: equipped ? 'off' : 'on', userId, view: item.id }))
    .setLabel(equipped ? 'Take off' : 'Wear')
    .setStyle(equipped ? ButtonStyle.Secondary : ButtonStyle.Success);
  return page(lines, item.color).addActionRowComponents(row(wear, back));
}

/** A view of the shop as things stand now; opens the buyer's wallet if they have none. */
export function shopCard(
  db: Db,
  { guildId, userId }: Buyer,
  view: string,
  now: number,
  notice?: ShopNotice,
): ContainerBuilder {
  const context: PageContext = {
    db,
    now,
    wallet: getOrCreateWallet(db, guildId, userId, now),
    page: (lines, accent = accents.brand) =>
      card(
        notice && !notice.ok ? accents.error : accent,
        ...(notice ? [`**${notice.text}**`] : []),
        ...lines,
      ),
  };
  if (view === 'freeze') return freezePage(context);
  const kind = cosmeticKinds.find((value) => value === view);
  if (kind) return cosmeticsPage(context, kind);
  const item = findCosmetic(view);
  return item ? cosmeticPage(context, item) : homePage(context);
}
