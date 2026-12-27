import type { ButtonInteraction } from 'discord.js';
import type { Db } from '../../db/index.js';
import { cardReply, coins, errorReply } from '../ui/index.js';
import { notYourShop, type ShopNotice, shopCard } from './cards.js';
import type { ShopId } from './custom-ids.js';
import { shopErrorText } from './errors.js';
import { buyStreakFreeze } from './freeze.js';
import type { Buyer } from './offer.js';

/** Runs a purchase; an expected refusal becomes the notice, anything else is thrown. */
function attempt(buy: () => string): ShopNotice {
  try {
    return { ok: true, text: buy() };
  } catch (error) {
    const text = shopErrorText(error);
    if (text === undefined) throw error;
    return { ok: false, text };
  }
}

/**
 * A press on the shop card. The coins move in one transaction before the card is redrawn, so a
 * failed edit loses the picture, never the purchase: `/shop` shows it.
 */
export async function shopPress(interaction: ButtonInteraction, id: ShopId, db: Db) {
  if (interaction.user.id !== id.userId) return interaction.reply(errorReply(notYourShop));
  const buyer: Buyer = { guildId: interaction.guildId as string, userId: id.userId };
  const now = Date.now();
  if (id.kind === 'page') {
    return interaction.update(cardReply(shopCard(db, buyer, id.page, now)));
  }
  if (id.item !== 'freeze') return interaction.update(cardReply(shopCard(db, buyer, 'home', now)));
  const notice = attempt(() => {
    const balance = buyStreakFreeze(db, buyer, id, now);
    return `Bought a streak freeze. Balance: ${coins(balance)}.`;
  });
  return interaction.update(cardReply(shopCard(db, buyer, 'freeze', now, notice)));
}
