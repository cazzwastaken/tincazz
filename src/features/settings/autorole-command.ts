import type { ChatInputCommandInteraction, GuildMember, Role } from 'discord.js';
import type { AutoRoleTarget } from '../../db/schema.js';
import { gateRoleTaken } from '../gate/index.js';
import { logConfig } from '../logs/index.js';
import { rolePanelRoleTaken } from '../role-panels/store.js';
import { shopRoleTaken } from '../shop/role-store.js';
import { accents, card, cardReply, errorReply } from '../ui/index.js';
import { botFacts, roleFacts, validateAutoRole } from './autorole.js';
import type { SettingsDeps } from './deps.js';
import { addAutoRole, removeAutoRole } from './store.js';

/** The `/settings autorole` subcommands. */

const targetLabel: Record<AutoRoleTarget, string> = { member: 'members', bot: 'bots' };

function autoroleArgs(interaction: ChatInputCommandInteraction) {
  const role = interaction.options.getRole('role', true) as Role;
  const target = (interaction.options.getString('target') ?? 'member') as AutoRoleTarget;
  return { role, target, label: targetLabel[target], guildId: interaction.guildId as string };
}

export async function autoroleAddCommand(
  interaction: ChatInputCommandInteraction,
  { db }: SettingsDeps,
) {
  const { role, target, label, guildId } = autoroleArgs(interaction);
  const guild = interaction.guild as NonNullable<typeof interaction.guild>;
  const invoker = interaction.member as GuildMember;
  const problem =
    validateAutoRole(roleFacts(role), botFacts(guild), {
      highest: invoker.roles.highest.position,
      isOwner: guild.ownerId === interaction.user.id,
    }) ??
    gateRoleTaken(db, guildId, role.id, 'an auto-role') ??
    rolePanelRoleTaken(db, guildId, role.id, 'an auto-role') ??
    shopRoleTaken(db, guildId, role.id, 'an auto-role');
  if (problem) return interaction.reply(errorReply(problem));

  const now = Date.now();
  const result = addAutoRole(db, guildId, role.id, target, now);
  if (result === 'exists') {
    return interaction.reply(errorReply(`<@&${role.id}> is already an auto-role for ${label}.`));
  }
  if (result === 'full') {
    return interaction.reply(errorReply(`You can have at most 10 auto-roles for ${label}.`));
  }
  void logConfig(
    guildId,
    { type: 'autorole_added', actorId: interaction.user.id, roleId: role.id, target },
    now,
  );
  return interaction.reply(
    cardReply(card(accents.brand, `New ${label} will get <@&${role.id}>.`), { ephemeral: true }),
  );
}

export async function autoroleRemoveCommand(
  interaction: ChatInputCommandInteraction,
  { db }: SettingsDeps,
) {
  const { role, target, label, guildId } = autoroleArgs(interaction);
  if (!removeAutoRole(db, guildId, role.id, target)) {
    return interaction.reply(errorReply(`<@&${role.id}> isn't an auto-role for ${label}.`));
  }
  void logConfig(guildId, {
    type: 'autorole_removed',
    actorId: interaction.user.id,
    roleId: role.id,
    target,
  });
  return interaction.reply(
    cardReply(card(accents.brand, `<@&${role.id}> is no longer given to new ${label}.`), {
      ephemeral: true,
    }),
  );
}
