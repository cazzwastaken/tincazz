import type { ChatInputCommandInteraction, GuildMember, Role } from 'discord.js';
import { gateRoleTaken } from '../gate/index.js';
import { logConfig } from '../logs/index.js';
import { rolePanelRoleTaken } from '../role-panels/store.js';
import { botFacts, roleFacts, validateAutoRole } from '../settings/autorole.js';
import type { SettingsDeps } from '../settings/deps.js';
import { jackpotRoleId, setJackpotRole } from '../settings/store.js';
import { shopRoleTaken } from '../shop/role-store.js';
import { accents, card, cardReply, errorReply } from '../ui/index.js';

/** The `/settings jackpot` subcommands: the role `assignJackpotRole` (`jackpot.ts`) hands out. */

export async function jackpotSetCommand(
  interaction: ChatInputCommandInteraction,
  { db }: SettingsDeps,
) {
  const role = interaction.options.getRole('role', true) as Role;
  const guildId = interaction.guildId as string;
  const guild = interaction.guild as NonNullable<typeof interaction.guild>;
  const invoker = interaction.member as GuildMember;
  const problem =
    validateAutoRole(roleFacts(role), botFacts(guild), {
      highest: invoker.roles.highest.position,
      isOwner: guild.ownerId === interaction.user.id,
    }) ??
    gateRoleTaken(db, guildId, role.id, 'the jackpot role') ??
    rolePanelRoleTaken(db, guildId, role.id, 'the jackpot role') ??
    shopRoleTaken(db, guildId, role.id, 'the jackpot role');
  if (problem) return interaction.reply(errorReply(problem));
  const previousRoleId = jackpotRoleId(db, guildId);
  if (previousRoleId === role.id) {
    return interaction.reply(errorReply(`<@&${role.id}> is already the jackpot role.`));
  }
  const now = Date.now();
  setJackpotRole(db, guildId, role.id, now);
  void logConfig(
    guildId,
    { type: 'jackpot_role_set', actorId: interaction.user.id, roleId: role.id, previousRoleId },
    now,
  );
  return interaction.reply(
    cardReply(card(accents.brand, `Gamba jackpot winners will get <@&${role.id}>.`), {
      ephemeral: true,
    }),
  );
}

export async function jackpotClearCommand(
  interaction: ChatInputCommandInteraction,
  { db }: SettingsDeps,
) {
  const guildId = interaction.guildId as string;
  const now = Date.now();
  const previous = setJackpotRole(db, guildId, null, now);
  if (previous === undefined) {
    return interaction.reply(errorReply("The jackpot role isn't set."));
  }
  void logConfig(
    guildId,
    { type: 'jackpot_role_cleared', actorId: interaction.user.id, roleId: previous },
    now,
  );
  return interaction.reply(
    cardReply(card(accents.brand, 'Gamba jackpots no longer give a role.'), { ephemeral: true }),
  );
}
