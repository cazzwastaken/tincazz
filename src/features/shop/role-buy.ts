import { container } from '@sapphire/framework';
import { type Guild, type GuildMember, Routes } from 'discord.js';
import { antinukeRoleWrite } from '../antinuke/role-lock.js';
import { heldBackRoleIds, isQuarantined } from '../antinuke/store.js';
import { gateRoleBlocked } from '../gate/kick.js';
import { freshBotFacts } from '../gate/verify.js';
import { classifyDiscordError } from '../moderation/discord-errors.js';
import { ModerationDispatchRefused, withModerationDispatch } from '../moderation/rest.js';
import { coins } from '../ui/index.js';
import type { ShopNotice } from './cards.js';
import { shopRoleTimerLimits } from './config.js';
import { shopErrorText } from './errors.js';
import type { Offer } from './offer.js';
import { shopRoleProblem } from './role-checks.js';
import { confirmGiven, confirmNotGiven, logRoleBought } from './role-outcome.js';
import { livePurchase, type Paid, renewPurchase, reservePurchase } from './role-purchase.js';
import {
  endPurchase,
  getPurchase,
  latestPurchase,
  postponePurchase,
  type RolePurchase,
  type ShopRoleItem,
  shopRoleItem,
} from './role-store.js';
import { untilText } from './role-text.js';

export interface RoleBuyResult {
  notice: ShopNotice;
  /** Whether the member has the role now, when this press found out. */
  holds?: boolean;
}

const refused = (text: string, holds?: boolean): RoleBuyResult => ({
  notice: { ok: false, text: `${text} Nothing was charged.` },
  ...(holds === undefined ? {} : { holds }),
});

/** Why this member may not be given the role now, whatever they pay; asked again at the request. */
function memberProblem(member: GuildMember, roleId: string): string | undefined {
  const { db } = container;
  const { guild, id } = member;
  if (isQuarantined(db, guild.id, id)) {
    return "Anti-nuke took your roles away, so you can't buy one until staff give them back.";
  }
  if (antinukeRoleWrite(guild.id, id) || heldBackRoleIds(db, guild.id, id).has(roleId)) {
    return "Anti-nuke is holding back your roles, so you can't buy one now.";
  }
  if (member.pending) return "Accept this server's rules first.";
  if (gateRoleBlocked(member)) return "The join gate hasn't let you in yet.";
  return undefined;
}

/** What Discord says now, not the cache: the member, and whether the role can still be sold. */
async function readBuyer(guild: Guild, userId: string, item: ShopRoleItem) {
  const [member, bot, roles, channels] = await Promise.all([
    guild.members.fetch({ user: userId, force: true }),
    guild.members.fetchMe({ force: true }),
    guild.roles.fetch(undefined, { force: true }),
    guild.channels.fetch(undefined, { force: true }),
  ]);
  const role = roles.get(item.roleId);
  const problem = role
    ? shopRoleProblem(container.db, role, freshBotFacts(bot, roles), channels.values())
    : 'role no longer exists';
  return { member, problem };
}

/**
 * Buys or renews a listed role. The coins and a `pending` row are committed before Discord is
 * asked, so whatever stops this afterwards leaves a row the timer settles by reading the member:
 *
 * - before the request, or refused: paid back here, or by the timer after a restart;
 * - given but not recorded, or no clear answer: the timer finds the role there or absent.
 */
export async function buyRole(
  guild: Guild,
  userId: string,
  itemId: number,
  shown: Offer,
): Promise<RoleBuyResult> {
  const { db, logger } = container;
  const buyer = { guildId: guild.id, userId };
  const item = shopRoleItem(db, guild.id, itemId);
  if (!item) return refused('This is no longer for sale.');
  const { roleId } = item;
  // The member read below says nothing about a purchase that moved on while it was under way, so
  // the purchase is read first and must be the same afterwards.
  const before = latestPurchase(db, buyer, roleId);
  const busy = busyText(before);
  if (busy) return refused(busy);

  let member: GuildMember;
  let problem: string | undefined;
  try {
    ({ member, problem } = await readBuyer(guild, userId, item));
  } catch {
    return refused("I couldn't check your roles. Try again in a moment.");
  }
  const own = memberProblem(member, roleId);
  if (own) return refused(own);
  if (problem) {
    return refused(`I can't sell <@&${roleId}> right now. Staff see why in \`/settings show\`.`);
  }

  const holds = member.roles.cache.has(roleId);
  const latest = latestPurchase(db, buyer, roleId);
  if (!samePurchase(before, latest)) {
    return refused(
      'Another purchase of this role was still being checked. Look again below.',
      latest?.status === 'active' ? true : undefined,
    );
  }
  // Its time may have run out during the read.
  const nowBusy = busyText(latest);
  if (nowBusy) return refused(nowBusy);
  const live = livePurchase(latest);
  // Active since before the read, and the role is not there: taken away by hand. That purchase is
  // over, and buying starts afresh.
  if (live && !holds) endPurchase(db, live.id, Date.now());
  const renewing = live !== undefined && holds;
  if (holds && (!live || live.expiresAt === null)) {
    return refused('You already have this role.', true);
  }

  let paid: Paid;
  try {
    paid = (renewing ? renewPurchase : reservePurchase)(db, buyer, itemId, shown, Date.now());
  } catch (error) {
    const text = shopErrorText(error);
    if (text === undefined) throw error;
    return { notice: { ok: false, text }, holds };
  }
  // The timer now watches this row, whatever becomes of this press.
  container.shopRoleTimer?.rearm();
  if (renewing) {
    logRoleBought(paid.purchase, shown.price, true);
    return {
      notice: {
        ok: true,
        text: `Renewed <@&${roleId}> ${untilText(paid.purchase.expiresAt)}. ${left(paid)}`,
      },
      holds,
    };
  }

  try {
    await giveRole(member, paid.purchase);
  } catch (error) {
    if (error instanceof ModerationDispatchRefused || classifyDiscordError(error) === 'refused') {
      const back = confirmNotGiven(paid.purchase.id, 'refused');
      return notGiven(roleId, back?.balance);
    }
    logger.warn(`Shop: no clear answer for purchase ${paid.purchase.id}`);
    postponePurchase(db, paid.purchase, Date.now() + shopRoleTimerLimits.settleAfterMs);
    container.shopRoleTimer?.rearm();
    return {
      notice: {
        ok: false,
        text: `Discord didn't confirm that you got <@&${roleId}>. I check again shortly: you either have the role or get your coins back. \`/coins history\` shows it.`,
      },
    };
  }
  const given = confirmGiven(paid.purchase.id) ?? getPurchase(db, paid.purchase.id);
  // The role was deleted while Discord answered: its cleanup paid the purchase back.
  if (given?.status !== 'active') return notGiven(roleId);
  return {
    notice: {
      ok: true,
      text: `You have <@&${roleId}> now ${untilText(given.expiresAt)}. ${left(paid)}`,
    },
    holds: true,
  };
}

/** Why nothing can be bought or ended now: a request for the last purchase may be under way. */
function busyText(purchase: RolePurchase | undefined): string | undefined {
  if (purchase?.status === 'pending') return 'Your last purchase is still being checked.';
  // The timer may be taking the role back: only it ends the purchase then. Another one started now
  // could lose its role to that request.
  if (
    purchase?.status === 'active' &&
    purchase.expiresAt !== null &&
    purchase.expiresAt <= Date.now()
  ) {
    return 'Your time is up and the role is being taken back. Try again in a moment.';
  }
  return undefined;
}

const samePurchase = (a: RolePurchase | undefined, b: RolePurchase | undefined) =>
  a?.id === b?.id && a?.status === b?.status && a?.expiresAt === b?.expiresAt;

const left = ({ balance }: Paid) => `Balance: ${coins(balance)}.`;

const notGiven = (roleId: string, balance?: number): RoleBuyResult => ({
  notice: {
    ok: false,
    text: `I couldn't give you <@&${roleId}>, so you got your coins back.${balance === undefined ? '' : ` Balance: ${coins(balance)}.`}`,
  },
  holds: false,
});

/** Sends the one role request; refused when the purchase, or the member's standing, changed. */
async function giveRole(member: GuildMember, purchase: RolePurchase): Promise<void> {
  const { db } = container;
  const { guild } = member;
  const { id, userId, roleId } = purchase;
  const route = Routes.guildMemberRole(guild.id, userId, roleId);
  await withModerationDispatch(
    {
      retryRateLimit: false,
      allow: (url, method) => {
        if (method !== 'PUT' || !url.endsWith(route) || !guild.available) return false;
        if (getPurchase(db, id)?.status !== 'pending' || memberProblem(member, roleId))
          return false;
        // The request may have waited in the queue: the timer must not read before it can land.
        postponePurchase(db, purchase, Date.now() + shopRoleTimerLimits.claimMs);
        return true;
      },
    },
    // One ID, not an array: an array would replace the member's roles with cached ones.
    () => member.roles.add(roleId, `Role shop purchase #${id}`),
  );
}
