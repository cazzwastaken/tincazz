import type { Guild, GuildBasedChannel, Role } from 'discord.js';
import type { DbOrTx } from '../../db/index.js';
import { gateOverwriteProblem, gateRoleTaken, roleOverwrites } from '../gate/checks.js';
import { gateRoleForbiddenPermissions } from '../gate/config.js';
import { giveawaySettings } from '../giveaways/settings.js';
import { isLiveWinnerRole } from '../giveaways/store.js';
import { rolePanelRoleTaken } from '../role-panels/store.js';
import { alwaysRoleIds } from '../roles/store.js';
import { type BotFacts, botCannotAssign, botFacts, roleFacts } from '../settings/autorole.js';
import { autoRoles, jackpotRoleId } from '../settings/store.js';
import { isTicketStaffRole } from '../tickets/store.js';

const as = 'a shop role';

/** Why another feature's use of the role keeps it out of the shop, or undefined. */
function shopRoleConflict(db: DbOrTx, guildId: string, roleId: string): string | undefined {
  const role = `<@&${roleId}>`;
  const gate = gateRoleTaken(db, guildId, roleId, as);
  if (gate) return gate;
  if (jackpotRoleId(db, guildId) === roleId) {
    return `${role} is the gamba jackpot role, so it can't be ${as}.`;
  }
  if (
    autoRoles(db, guildId, 'member').includes(roleId) ||
    autoRoles(db, guildId, 'bot').includes(roleId)
  ) {
    return `${role} is an auto-role, so it can't be ${as}: new members get it for free.`;
  }
  if (alwaysRoleIds(db, guildId).includes(roleId)) {
    return `${role} is an always-role, so it can't be ${as}: every member has it.`;
  }
  if (isLiveWinnerRole(db, guildId, roleId)) {
    return `${role} is the prize of a running giveaway, so it can't be ${as} until that ends.`;
  }
  if (isTicketStaffRole(db, guildId, roleId)) {
    return `${role} handles tickets, so it can't be ${as}: anyone could buy into your staff.`;
  }
  if (giveawaySettings(db, guildId).managerRoleId === roleId) {
    return `${role} manages giveaways, so it can't be ${as}: anyone could buy into your staff.`;
  }
  return rolePanelRoleTaken(db, guildId, roleId, as);
}

/**
 * Why a role can't be sold, or undefined. Asked when staff list it, whenever it is shown and again
 * at every purchase: a listed role can gain a moderator permission or move above the bot.
 */
export function shopRoleProblem(
  db: DbOrTx,
  role: Role,
  bot: BotFacts,
  channels: Iterable<GuildBasedChannel | null>,
): string | undefined {
  const facts = roleFacts(role);
  if (facts.id === facts.guildId) return "`@everyone` can't be sold.";
  const problem = botCannotAssign(facts, bot);
  if (problem) return problem;
  if ((facts.permissions & gateRoleForbiddenPermissions) !== 0n) {
    return `That role has moderator permissions, so it can't be ${as}.`;
  }
  return (
    gateOverwriteProblem(facts.id, roleOverwrites(channels, facts.id), as) ??
    shopRoleConflict(db, facts.guildId, facts.id)
  );
}

/** `shopRoleProblem` from the cache, for cards and settings. */
export function cachedShopRoleProblem(db: DbOrTx, guild: Guild, roleId: string) {
  const role = guild.roles.cache.get(roleId);
  if (!role) return 'role no longer exists';
  return shopRoleProblem(db, role, botFacts(guild), guild.channels.cache.values());
}
