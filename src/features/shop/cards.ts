import { ActionRowBuilder, ButtonBuilder, ButtonStyle, type ContainerBuilder } from 'discord.js';
import type { Db } from '../../db/index.js';
import { getOrCreateWallet, streakState, type Wallet } from '../economy/index.js';
import { accents, card, coins } from '../ui/index.js';
import { streakFreeze } from './config.js';
import { encodeShopId, type ShopPage } from './custom-ids.js';
import { freezeOffer } from './freeze.js';
import type { Buyer, Offer } from './offer.js';

export const notYourShop = "This isn't your shop card. Use `/shop` to get your own.";

/** What a press led to, shown above the page it leaves the buyer on. */
export interface ShopNotice {
  text: string;
  ok: boolean;
}

const pageButton = (userId: string, page: ShopPage, label: string) =>
  new ButtonBuilder()
    .setCustomId(encodeShopId({ kind: 'page', userId, page }))
    .setLabel(label)
    .setStyle(ButtonStyle.Secondary);

/** The second press: it names the price, and the line above it the balance it leaves. */
function buyButton(userId: string, item: string, offer: Offer, balance: number, label = 'Buy') {
  return new ButtonBuilder()
    .setCustomId(encodeShopId({ kind: 'buy', userId, item, ...offer }))
    .setLabel(`${label} for ${coins(offer.price)}`)
    .setStyle(ButtonStyle.Primary)
    .setDisabled(balance < offer.price);
}

const afterLine = (balance: number, price: number) =>
  balance >= price
    ? `Price **${coins(price)}** · balance after **${coins(balance - price)}**`
    : `Price **${coins(price)}** · you need ${coins(price - balance)} more`;

function build(
  notice: ShopNotice | undefined,
  text: string[],
  ...rows: ButtonBuilder[][]
): ContainerBuilder {
  const body = card(
    notice ? (notice.ok ? accents.win : accents.error) : accents.brand,
    ...(notice ? [notice.text] : []),
    text.join('\n'),
  );
  for (const buttons of rows) {
    body.addActionRowComponents(new ActionRowBuilder<ButtonBuilder>().addComponents(...buttons));
  }
  return body;
}

const freezeState = (wallet: Wallet) => (wallet.streakFreeze ? 'you have one' : 'not held');

function homePage(wallet: Wallet, notice?: ShopNotice) {
  const { userId } = wallet;
  return build(
    notice,
    [
      '## Shop',
      `<@${userId}> has **${coins(wallet.balance)}** coins`,
      `**❄️ Streak freeze** · ${coins(streakFreeze.price)} · ${freezeState(wallet)}`,
      '-# Coins spent here are gone. Pick something to see its price and what you would have left.',
    ],
    [pageButton(userId, 'freeze', 'Streak freeze')],
  );
}

function freezePage(wallet: Wallet, now: number, notice?: ShopNotice) {
  const { userId, balance } = wallet;
  const { live, usesFreeze } = streakState(wallet, now);
  const offer = freezeOffer(wallet);
  const lines = [
    '## ❄️ Streak freeze',
    'Miss one UTC day of `/daily` and your next claim uses the freeze to keep your streak. Miss more and the streak starts over, but you keep the freeze.',
    `Your daily streak: **${live} ${live === 1 ? 'day' : 'days'}**`,
  ];
  const back = pageButton(userId, 'home', 'Back');
  if (wallet.streakFreeze) {
    lines.push(
      usesFreeze
        ? 'You missed yesterday: **claim `/daily` today** and your freeze keeps the streak.'
        : '**You have a freeze.** You can hold one at a time.',
    );
    return build(notice, lines, [back]);
  }
  lines.push(afterLine(balance, offer.price));
  return build(notice, lines, [buyButton(userId, 'freeze', offer, balance), back]);
}

/** A page of the shop as things stand now; opens the buyer's wallet if they have none. */
export function shopCard(
  db: Db,
  { guildId, userId }: Buyer,
  page: ShopPage,
  now: number,
  notice?: ShopNotice,
): ContainerBuilder {
  const wallet = getOrCreateWallet(db, guildId, userId, now);
  switch (page) {
    case 'home':
      return homePage(wallet, notice);
    case 'freeze':
      return freezePage(wallet, now, notice);
  }
}
