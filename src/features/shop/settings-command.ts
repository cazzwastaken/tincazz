import type { ChatInputCommandInteraction, Guild } from 'discord.js';
import { type DurationRules, durationUnits, parseCompoundDuration } from '../duration/index.js';
import { logConfig } from '../logs/send.js';
import { fetchCaller, manageRoles, manageServer } from '../roles/commands.js';
import type { SettingsDeps } from '../settings/deps.js';
import { accents, card, cardReply, coins, errorReply } from '../ui/index.js';
import { shopRoles } from './config.js';
import { cachedShopRoleProblem } from './role-checks.js';
import { liveShopPurchases, removeShopRole, setShopRole } from './role-store.js';
import { shopDurationText } from './role-text.js';

/**
 * The `/settings shop` subcommands. Kept out of `commands/` so Sapphire does not load them;
 * `commands/admin/settings.ts` checks Manage Server first.
 */

const durationRules: DurationRules = {
  units: { ...durationUnits.hour, ...durationUnits.day, ...durationUnits.week },
  minMs: shopRoles.minDurationMs,
  maxMs: shopRoles.maxDurationMs,
  maxDigits: 5,
  maxLength: 32,
};

/** `/settings shop add role price [duration]`: lists a role, or changes a listed one. */
export async function shopAddCommand(
  interaction: ChatInputCommandInteraction,
  { db }: SettingsDeps,
): Promise<unknown> {
  const guild = interaction.guild as Guild;
  const { options } = interaction;
  const roleId = options.getRole('role', true).id;
  const price = options.getInteger('price', true);
  const typed = options.getString('duration');
  const caller = await fetchCaller(interaction, guild, manageServer, manageRoles);
  if (!caller) return;
  const refuse = (text: string) => interaction.editReply(errorReply(text));

  const durationMs = typed === null ? null : parseCompoundDuration(typed, durationRules);
  if (typed !== null && durationMs === null) {
    return refuse('`duration` is 1 hour to 365 days, like `12h`, `30d` or `2w`.');
  }
  const role = guild.roles.cache.get(roleId);
  if (!role) return refuse("That role isn't in this server anymore.");
  const problem = cachedShopRoleProblem(db, guild, roleId);
  if (problem) return refuse(problem);
  if (!caller.isOwner && role.position >= caller.highest) {
    return refuse('That role is at or above your highest role.');
  }

  const now = Date.now();
  const result = setShopRole(db, { guildId: guild.id, roleId, price, durationMs }, now);
  const terms = `**${coins(price)}** coins, ${shopDurationText(durationMs)}`;
  if (result.kind === 'unchanged') {
    return refuse(`<@&${roleId}> is already sold for ${terms}.`);
  }
  if (result.kind === 'full') {
    return refuse(
      `The shop can sell up to ${shopRoles.maxItems} roles. Remove one with \`/settings shop remove\` first.`,
    );
  }
  const previous = result.kind === 'changed' ? result.previous : undefined;
  void logConfig(
    guild.id,
    {
      type: 'shop_role_set',
      actorId: interaction.user.id,
      roleId,
      price,
      durationMs,
      ...(previous ? { previous: { price: previous.price, durationMs: previous.durationMs } } : {}),
    },
    now,
  );
  return interaction.editReply(
    cardReply(
      card(
        accents.brand,
        previous
          ? `<@&${roleId}> now costs ${terms}. Whoever has it already keeps the time they paid for.`
          : `Members can buy <@&${roleId}> in \`/shop\` for ${terms}. The coins are gone for good, not paid to anyone.`,
      ),
    ),
  );
}

/** `/settings shop remove role`: stops selling it; buyers keep their time. */
export async function shopRemoveCommand(
  interaction: ChatInputCommandInteraction,
  { db }: SettingsDeps,
): Promise<unknown> {
  const guild = interaction.guild as Guild;
  const roleId = interaction.options.getRole('role', true).id;
  if (!(await fetchCaller(interaction, guild, manageServer))) return;
  if (!removeShopRole(db, guild.id, roleId)) {
    return interaction.editReply(errorReply(`<@&${roleId}> isn't sold in the shop.`));
  }
  void logConfig(guild.id, {
    type: 'shop_role_removed',
    actorId: interaction.user.id,
    roleId,
  });
  const waiting = liveShopPurchases(db, guild.id, roleId);
  return interaction.editReply(
    cardReply(
      card(
        accents.brand,
        `<@&${roleId}> is no longer sold. ${
          waiting > 0
            ? `${waiting} ${waiting === 1 ? 'member keeps' : 'members keep'} it until their time is up.`
            : 'Whoever bought it for good keeps it.'
        }`,
      ),
    ),
  );
}
