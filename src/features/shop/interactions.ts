import type { ButtonInteraction, StringSelectMenuInteraction } from 'discord.js';
import type { Db } from '../../db/index.js';
import { cardReply, coins, errorReply } from '../ui/index.js';
import { notYourShop, roleItemId, type ShopNotice, shopCard, visitorOf } from './cards.js';
import { cosmeticLabel, findCosmetic } from './catalogue.js';
import { buyCosmetic, wearCosmetic } from './cosmetics.js';
import type { ShopId } from './custom-ids.js';
import { shopErrorText } from './errors.js';
import { buyStreakFreeze } from './freeze.js';
import type { Buyer } from './offer.js';
import { buyRole, type RoleBuyResult } from './role-buy.js';
import { shopRoleItem } from './role-store.js';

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
 * failed edit loses the picture, never the purchase: `/shop` shows it. A role also needs Discord
 * (`role-buy.ts`).
 */
export async function shopPress(
  interaction: ButtonInteraction | StringSelectMenuInteraction,
  press: ShopPress,
  db: Db,
) {
  if (interaction.user.id !== press.userId) return interaction.reply(errorReply(notYourShop));
  const buyer = visitorOf({
    guild: interaction.guild,
    guildId: interaction.guildId,
    member: interaction.member,
    userId: press.userId,
  });
  const now = Date.now();
  const roleItem = press.kind === 'buy' ? roleItemId(press.view) : undefined;
  if (press.kind === 'buy' && roleItem !== undefined) {
    // Discord is asked, which can take longer than a press may wait. Nothing is charged if this
    // fails.
    await interaction.deferUpdate();
    const { notice, holds }: RoleBuyResult = interaction.guild
      ? await buyRole(interaction.guild, press.userId, roleItem, press)
      : { notice: { ok: false, text: "I can't read this server now. Nothing was charged." } };
    const item = shopRoleItem(db, buyer.guildId, roleItem);
    const roleIds = buyer.roleIds && new Set(buyer.roleIds);
    // The cached member learns about the change later.
    if (item && holds !== undefined) roleIds?.[holds ? 'add' : 'delete'](item.roleId);
    return interaction.editReply(
      cardReply(
        shopCard(db, { ...buyer, ...(roleIds ? { roleIds } : {}) }, press.view, Date.now(), notice),
      ),
    );
  }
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
