import {
  ActionRowBuilder,
  type APIInteractionGuildMember,
  ButtonBuilder,
  ButtonStyle,
  type ContainerBuilder,
  type Guild,
  type GuildMember,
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
import { cachedShopRoleProblem } from './role-checks.js';
import { livePurchase, renewedUntil, roleOffer } from './role-purchase.js';
import { latestPurchase, type ShopRoleItem, shopRoleItem, shopRoleItemList } from './role-store.js';
import { shopDurationText, untilText } from './role-text.js';

export const notYourShop = "This isn't your shop card. Use `/shop` to get your own.";

/** What a press led to, shown above the view it leaves the buyer on. */
export interface ShopNotice {
  text: string;
  ok: boolean;
}

/** Whose card it is, and what Discord told us about them for the role pages. */
export interface Visitor extends Buyer {
  /** Null when the server isn't cached: the role pages then show the roles by ID only. */
  guild?: Guild | null;
  /** The roles the member had when they pressed or ran the command. */
  roleIds?: ReadonlySet<string>;
}

/** The visitor behind a command or press; Discord sends the member's roles with each. */
export function visitorOf(source: {
  guild: Guild | null;
  guildId: string | null;
  member: GuildMember | APIInteractionGuildMember | null;
  userId: string;
}): Visitor {
  const { guild, guildId, member, userId } = source;
  const roles = member?.roles;
  return {
    guild,
    guildId: guildId as string,
    userId,
    ...(roles ? { roleIds: new Set(Array.isArray(roles) ? roles : roles.cache.keys()) } : {}),
  };
}

/** The view of a listed role, and the item it names; anything else is undefined. */
const roleView = (itemId: number) => `role-${itemId}`;
export function roleItemId(view: string): number | undefined {
  const match = /^role-([1-9]\d{0,14})$/.exec(view);
  return match ? Number(match[1]) : undefined;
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
  visitor: Visitor;
  wallet: Wallet;
  now: number;
  /** A card in the notice's colour, or `accent`, with the notice on top. */
  page(lines: string[], accent?: number): ContainerBuilder;
}

function homePage({ db, wallet, page }: PageContext) {
  const { userId, guildId } = wallet;
  const roles = shopRoleItemList(db, guildId).length;
  return page([
    '## Shop',
    `<@${userId}> has **${coins(wallet.balance)}** coins`,
    `**❄️ Streak freeze** · ${coins(streakFreeze.price)}${wallet.streakFreeze ? ' · you have one' : ''}\nKeeps your daily streak when you miss a day.`,
    '**🎨 Accent colours, 🏷️ titles and ✨ badges**\nShown on your `/balance` and `/stats` in this server.',
    ...(roles > 0
      ? [`**🎭 Roles** · ${roles} for sale\nServer roles picked by the staff here.`]
      : []),
    '-# Coins spent here are gone. Pick something to see its price and what you would have left.',
  ]).addActionRowComponents(
    row(
      openButton(userId, 'freeze', 'Streak freeze'),
      openButton(userId, 'accent', 'Accents'),
      openButton(userId, 'title', 'Titles'),
      openButton(userId, 'badge', 'Badges'),
      ...(roles > 0 ? [openButton(userId, 'roles', 'Roles')] : []),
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

function rolesPage({ db, visitor, wallet, page }: PageContext) {
  const { userId, guildId } = wallet;
  const items = shopRoleItemList(db, guildId);
  const back = row(openButton(userId, 'home', 'Back'));
  if (items.length === 0) {
    return page(['## 🎭 Roles', 'No roles are for sale here now.']).addActionRowComponents(back);
  }
  const terms = (item: ShopRoleItem) =>
    `${coins(item.price)} coins ${shopDurationText(item.durationMs)}`;
  const select = new StringSelectMenuBuilder()
    .setCustomId(encodeShopId({ kind: 'pick', userId }))
    .setPlaceholder('Pick one to see it')
    .addOptions(
      items.map((item) => ({
        // Plain text: a menu shows no Markdown or mentions.
        label: visitor.guild?.roles.cache.get(item.roleId)?.name ?? `Role ${item.roleId}`,
        value: roleView(item.id),
        description: terms(item),
      })),
    );
  return page([
    '## 🎭 Roles',
    items.map((item) => `<@&${item.roleId}> · ${terms(item)}`).join('\n'),
    `-# You have ${coins(wallet.balance)} coins.`,
  ])
    .addActionRowComponents(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(select))
    .addActionRowComponents(back);
}

function rolePage({ db, visitor, wallet, now, page }: PageContext, item: ShopRoleItem) {
  const { userId, balance } = wallet;
  const { roleId, durationMs } = item;
  const view = roleView(item.id);
  const back = openButton(userId, 'roles', 'Back');
  const latest = latestPurchase(db, wallet, roleId);
  const holds = visitor.roleIds?.has(roleId);
  const due = latest?.status === 'active' && latest.expiresAt !== null && latest.expiresAt <= now;
  // An active purchase whose role was taken away by hand is over: the role can be bought again. Once
  // its time is up only the timer ends it, so nothing is for sale until then.
  const live = holds === false && latest?.status === 'active' ? undefined : livePurchase(latest);
  const lines = [`## <@&${roleId}>`, `Yours ${shopDurationText(durationMs)} once bought.`];
  const plain = (text: string, ...buttons: ButtonBuilder[]) =>
    page([...lines, text]).addActionRowComponents(row(...buttons, back));

  if (live?.status === 'pending') {
    return plain(
      'Your purchase is being checked: you get the role or your coins back.',
      openButton(userId, view, 'Check again'),
    );
  }
  if (live?.expiresAt === null) return plain('**You have this role** for good.');
  if (due) {
    return plain(
      'Your time is up: the role is being taken back, and then you can buy it again.',
      openButton(userId, view, 'Check again'),
    );
  }
  if (!live && holds) return plain('**You already have this role.**');
  if (visitor.guild && cachedShopRoleProblem(db, visitor.guild, roleId)) {
    return plain("I can't sell this role right now. Staff see why in `/settings show`.");
  }
  if (live && live.expiresAt !== null) {
    const until = renewedUntil(item, live.expiresAt, now);
    lines.push(`**You have this role** ${untilText(live.expiresAt)}.`);
    if (until === undefined) return plain('That is as far ahead as it goes. Renew it later.');
    lines.push(`Renewing makes it yours ${untilText(until)}.`);
  } else {
    lines.push('-# If you leave the server, you lose it without a refund.');
  }
  const offer = roleOffer(item, latest, live ? 'renew' : 'buy');
  return plain(afterLine(balance, offer.price), buyButton(userId, view, offer, balance));
}

/** A view of the shop as things stand now; opens the buyer's wallet if they have none. */
export function shopCard(
  db: Db,
  visitor: Visitor,
  view: string,
  now: number,
  notice?: ShopNotice,
): ContainerBuilder {
  const { guildId, userId } = visitor;
  const context: PageContext = {
    db,
    visitor,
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
  const roleId = roleItemId(view);
  if (view === 'roles' || roleId !== undefined) {
    // A role no longer sold falls back to what is.
    const listed = roleId === undefined ? undefined : shopRoleItem(db, guildId, roleId);
    return listed ? rolePage(context, listed) : rolesPage(context);
  }
  const item = findCosmetic(view);
  return item ? cosmeticPage(context, item) : homePage(context);
}
