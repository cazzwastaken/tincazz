import {
  type ChatInputCommandInteraction,
  type Guild,
  MessageFlags,
  PermissionFlagsBits,
  type Role,
} from 'discord.js';
import type { Db } from '../../db/index.js';
import { logMod } from '../logs/send.js';
import { botFacts, roleFacts } from '../settings/autorole.js';
import { logChannelId } from '../settings/store.js';
import { accents, card, cardReply, errorReply } from '../ui/index.js';
import { queueRetroRun, startRoleRun } from './bulk.js';
import { type Caller, type RoleAction, roleActionProblem } from './checks.js';
import { alwaysRoles, type RoleTarget } from './config.js';
import { addAlwaysRole, alwaysRoleIds, removeAlwaysRole } from './store.js';

export interface RoleCommandDeps {
  db: Db;
}

/** For replies after a defer, which are already ephemeral. */
const done = (interaction: ChatInputCommandInteraction, text: string) =>
  interaction.editReply(cardReply(card(accents.brand, text)));
const refuse = (interaction: ChatInputCommandInteraction, text: string) =>
  interaction.editReply(cardReply(card(accents.error, text)));

/**
 * Defers, then reads the caller from a freshly fetched member. Answers and returns undefined when
 * they can't be fetched or lack Manage Roles server-wide.
 */
async function roleManager(
  interaction: ChatInputCommandInteraction,
  guild: Guild,
): Promise<Caller | undefined> {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const member = await guild.members
    .fetch({ user: interaction.user.id, force: true })
    .catch(() => undefined);
  if (!member) {
    await refuse(interaction, "I couldn't check your permissions. Try again.");
    return undefined;
  }
  if (!member.permissions.has(PermissionFlagsBits.ManageRoles)) {
    await refuse(interaction, 'You need the Manage Roles permission to do that.');
    return undefined;
  }
  return {
    highest: member.roles.highest.position,
    isOwner: guild.ownerId === interaction.user.id,
    permissions: member.permissions.bitfield,
  };
}

function problemWith(
  db: Db,
  guild: Guild,
  role: Role,
  caller: Caller,
  action: RoleAction,
  targetIsBot?: boolean,
): string | undefined {
  return roleActionProblem({
    action,
    role: roleFacts(role),
    bot: botFacts(guild),
    caller,
    isAlwaysRole: alwaysRoleIds(db, guild.id).includes(role.id),
    targetIsBot,
  });
}

async function changeMember(
  interaction: ChatInputCommandInteraction,
  { db }: RoleCommandDeps,
  action: 'add' | 'remove',
) {
  const guild = interaction.guild as Guild;
  const role = interaction.options.getRole('role', true) as Role;
  const userId = interaction.options.getUser('user', true).id;
  const caller = await roleManager(interaction, guild);
  if (!caller) return;

  const member = await guild.members.fetch({ user: userId, force: true }).catch(() => undefined);
  if (!member) return refuse(interaction, "That user isn't in this server.");
  const problem = problemWith(db, guild, role, caller, action, member.user.bot);
  if (problem) return refuse(interaction, problem);
  if (member.roles.cache.has(role.id) === (action === 'add')) {
    const has = action === 'add' ? 'already has' : "doesn't have";
    return refuse(interaction, `<@${userId}> ${has} <@&${role.id}>.`);
  }

  const actorId = interaction.user.id;
  // One id, not an array: an array would replace all the member's roles with cached ones.
  try {
    await member.roles[action](role.id, `role command by ${actorId}`);
  } catch {
    return refuse(
      interaction,
      `I couldn't ${action} <@&${role.id}>. Check my permissions and role position.`,
    );
  }
  void logMod(guild.id, {
    type: 'role_member_changed',
    actorId,
    userId,
    action,
    roleId: role.id,
  });
  return done(
    interaction,
    action === 'add'
      ? `Gave <@&${role.id}> to <@${userId}>.`
      : `Removed <@&${role.id}> from <@${userId}>.`,
  );
}

async function changeEveryone(
  interaction: ChatInputCommandInteraction,
  { db }: RoleCommandDeps,
  action: 'add' | 'remove',
) {
  const guild = interaction.guild as Guild;
  const role = interaction.options.getRole('role', true) as Role;
  const target = (interaction.options.getString('target') ?? 'humans') as RoleTarget;
  const caller = await roleManager(interaction, guild);
  if (!caller) return;
  const problem = problemWith(db, guild, role, caller, `${action}-all`);
  if (problem) return refuse(interaction, problem);

  const result = startRoleRun({
    guild,
    roleId: role.id,
    action,
    target,
    actorId: interaction.user.id,
    retro: false,
  });
  if (result === 'busy') {
    return refuse(
      interaction,
      'A role run is already going in this server. Try again when it finishes.',
    );
  }
  const hint = logChannelId(db, guild.id, 'mod')
    ? ''
    : ' No mod log is set, so set one with `/settings logs set` to see it.';
  return done(interaction, `Started. The mod log shows the result.${hint}`);
}

/** `/role add|remove|add-all|remove-all` */
export async function roleCommand(
  interaction: ChatInputCommandInteraction,
  deps: RoleCommandDeps,
): Promise<unknown> {
  const sub = interaction.options.getSubcommand() as Exclude<RoleAction, 'always'>;
  if (sub === 'add' || sub === 'remove') return changeMember(interaction, deps, sub);
  return changeEveryone(interaction, deps, sub === 'add-all' ? 'add' : 'remove');
}

/** `/settings alwaysrole add role`. The command has already checked Manage Server. */
export async function alwaysRoleAddCommand(
  interaction: ChatInputCommandInteraction,
  { db }: RoleCommandDeps,
): Promise<unknown> {
  const guild = interaction.guild as Guild;
  const role = interaction.options.getRole('role', true) as Role;
  const caller = await roleManager(interaction, guild);
  if (!caller) return;
  const problem = problemWith(db, guild, role, caller, 'always');
  if (problem) return refuse(interaction, problem);

  const now = Date.now();
  const result = addAlwaysRole(db, guild.id, role.id, now);
  if (result === 'exists') return refuse(interaction, `<@&${role.id}> is already an always-role.`);
  if (result === 'full') {
    return refuse(interaction, `You can have at most ${alwaysRoles.max} always-roles.`);
  }
  const actorId = interaction.user.id;
  void logMod(guild.id, { type: 'alwaysrole_added', actorId, roleId: role.id }, now);
  // Before the reply, so a failed reply can't leave current members without the role.
  const pass =
    queueRetroRun(guild, role.id, actorId) === 'started'
      ? 'Adding it to current members now.'
      : 'Adding it to current members is queued behind the current role run.';
  return done(interaction, `<@&${role.id}> is now an always-role. ${pass}`);
}

/** `/settings alwaysrole remove role`. The command has already checked Manage Server. */
export async function alwaysRoleRemoveCommand(
  interaction: ChatInputCommandInteraction,
  { db }: RoleCommandDeps,
): Promise<unknown> {
  const guildId = interaction.guildId as string;
  const role = interaction.options.getRole('role', true) as Role;
  if (!removeAlwaysRole(db, guildId, role.id)) {
    return interaction.reply(errorReply(`<@&${role.id}> isn't an always-role.`));
  }
  void logMod(guildId, {
    type: 'alwaysrole_removed',
    actorId: interaction.user.id,
    roleId: role.id,
  });
  return interaction.reply(
    cardReply(
      card(accents.brand, `<@&${role.id}> is no longer an always-role. Members keep the role.`),
      { ephemeral: true },
    ),
  );
}
