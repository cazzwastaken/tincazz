import type { ButtonInteraction, StringSelectMenuInteraction } from 'discord.js';
import type { Db } from '../../db/index.js';
import { cardReply, coins, errorReply } from '../ui/index.js';
import { notYourShop, type ShopNotice, shopCard } from './cards.js';
import { cosmeticLabel, findCosmetic } from './catalogue.js';
import { buyCosmetic, wearCosmetic } from './cosmetics.js';
import type { ShopId } from './custom-ids.js';
import { shopErrorText } from './errors.js';
import { buyStreakFreeze } from './freeze.js';
import type { Buyer } from './offer.js';

/** A control and, for a select menu, what was picked. */
export type ShopPress = Exclude<ShopId, { kind: 'pick' }>;

/** Runs a press; an expected refusal becomes the notice, anything else is thrown. */
function attempt(run: () => string): ShopNotice {
  try {
    return { ok: true, text: run() };
  } catch (error) {
    const text = shopErrorText(error);
    if (text === undefined) throw error;
    return { ok: false, text };
  }
}

function buy(db: Db, buyer: Buyer, press: ShopPress & { kind: 'buy' }, now: number): string {
  if (press.view === 'freeze') {
    const balance = buyStreakFreeze(db, buyer, press, now);
    return `Bought a streak freeze. Balance: ${coins(balance)}.`;
  }
  const balance = buyCosmetic(db, buyer, press.view, press, now);
  const item = findCosmetic(press.view);
  return `Bought ${item && cosmeticLabel(item)}, and you are wearing it. Balance: ${coins(balance)}.`;
}

/**
 * A press on the shop card. The coins move in one transaction before the card is redrawn, so a
 * failed edit loses the picture, never the purchase: `/shop` shows it.
 */
export async function shopPress(
  interaction: ButtonInteraction | StringSelectMenuInteraction,
  press: ShopPress,
  db: Db,
) {
  if (interaction.user.id !== press.userId) return interaction.reply(errorReply(notYourShop));
  const buyer: Buyer = { guildId: interaction.guildId as string, userId: press.userId };
  const now = Date.now();
  let notice: ShopNotice | undefined;
  if (press.kind === 'buy') {
    notice = attempt(() => buy(db, buyer, press, now));
  } else if (press.kind !== 'open') {
    const on = press.kind === 'on';
    notice = attempt(() => {
      wearCosmetic(db, buyer, press.view, on);
      return on ? 'You are wearing it now.' : 'You took it off.';
    });
  }
  return interaction.update(cardReply(shopCard(db, buyer, press.view, now, notice)));
}
