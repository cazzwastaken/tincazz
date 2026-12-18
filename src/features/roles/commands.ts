import {
  type ChatInputCommandInteraction,
  type Guild,
  MessageFlags,
  PermissionFlagsBits,
  type Role,
} from 'discord.js';
import type { Db } from '../../db/index.js';
import { isQuarantined, quarantinedStaffText } from '../antinuke/store.js';
import { gateRoleTaken } from '../gate/checks.js';
import { logConfig, logMod } from '../logs/send.js';
import { botFacts, roleFacts } from '../settings/autorole.js';
import { settingsNeedsManageServer } from '../settings/cards.js';
import { logChannelId } from '../settings/store.js';
import { accents, card, cardReply } from '../ui/index.js';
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

export type Requirement = readonly [permission: bigint, refusal: string];

export const manageRoles: Requirement = [
  PermissionFlagsBits.ManageRoles,
  'You need the Manage Roles permission to do that.',
];
export const manageServer: Requirement = [
  PermissionFlagsBits.ManageGuild,
  settingsNeedsManageServer,
];
export const kickMembers: Requirement = [
  PermissionFlagsBits.KickMembers,
  'You need the Kick Members permission to have the gate kick young accounts.',
];

/**
 * Defers, then reads the caller from a freshly fetched member. Answers and returns undefined when
 * they can't be fetched or lack a required permission server-wide.
 */
export async function fetchCaller(
  interaction: ChatInputCommandInteraction,
  guild: Guild,
  ...required: Requirement[]
): Promise<Caller | undefined> {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const member = await guild.members
    .fetch({ user: interaction.user.id, force: true })
    .catch(() => undefined);
  if (!member) {
    await refuse(interaction, "I couldn't check your permissions. Try again.");
    return undefined;
  }
  const missing = required.find(([permission]) => !member.permissions.has(permission));
  if (missing) {
    await refuse(interaction, missing[1]);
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
  roleId: string,
  caller: Caller,
  action: RoleAction,
  targetIsBot?: boolean,
): string | undefined {
  const role = guild.roles.cache.get(roleId);
  if (!role) return "That role isn't in this server anymore.";
  return roleActionProblem({
    action,
    role: roleFacts(role),
    bot: botFacts(guild),
    caller,
    isAlwaysRole: alwaysRoleIds(db, guild.id).includes(roleId),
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
  const caller = await fetchCaller(interaction, guild, manageRoles);
  if (!caller) return;
  if (isQuarantined(db, guild.id, interaction.user.id)) {
    return refuse(interaction, quarantinedStaffText(db, guild.id));
  }

  const member = await guild.members.fetch({ user: userId, force: true }).catch(() => undefined);
  if (!member) return refuse(interaction, "That user isn't in this server.");
  const problem = problemWith(db, guild, role.id, caller, action, member.user.bot);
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
  const caller = await fetchCaller(interaction, guild, manageRoles);
  if (!caller) return;
  if (isQuarantined(db, guild.id, interaction.user.id)) {
    return refuse(interaction, quarantinedStaffText(db, guild.id));
  }
  const problem = problemWith(db, guild, role.id, caller, `${action}-all`);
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

/** `/settings alwaysrole add role` */
export async function alwaysRoleAddCommand(
  interaction: ChatInputCommandInteraction,
  { db }: RoleCommandDeps,
): Promise<unknown> {
  const guild = interaction.guild as Guild;
  const role = interaction.options.getRole('role', true) as Role;
  const caller = await fetchCaller(interaction, guild, manageServer, manageRoles);
  if (!caller) return;
  const problem =
    problemWith(db, guild, role.id, caller, 'always') ??
    gateRoleTaken(db, guild.id, role.id, 'an always-role');
  if (problem) return refuse(interaction, problem);

  const now = Date.now();
  const result = addAlwaysRole(db, guild.id, role.id, now);
  if (result === 'exists') return refuse(interaction, `<@&${role.id}> is already an always-role.`);
  if (result === 'full') {
    return refuse(interaction, `You can have at most ${alwaysRoles.max} always-roles.`);
  }
  const actorId = interaction.user.id;
  void logConfig(guild.id, { type: 'alwaysrole_added', actorId, roleId: role.id }, now);
  // Before the reply, so a failed reply can't leave current members without the role.
  const pass =
    queueRetroRun(guild, role.id, actorId) === 'started'
      ? 'Adding it to current members now.'
      : 'Adding it to current members is queued behind the current role run.';
  return done(interaction, `<@&${role.id}> is now an always-role. ${pass}`);
}

/** `/settings alwaysrole remove role` */
export async function alwaysRoleRemoveCommand(
  interaction: ChatInputCommandInteraction,
  { db }: RoleCommandDeps,
): Promise<unknown> {
  const guild = interaction.guild as Guild;
  const role = interaction.options.getRole('role', true) as Role;
  if (!(await fetchCaller(interaction, guild, manageServer))) return;
  if (!removeAlwaysRole(db, guild.id, role.id)) {
    return refuse(interaction, `<@&${role.id}> isn't an always-role.`);
  }
  void logConfig(guild.id, {
    type: 'alwaysrole_removed',
    actorId: interaction.user.id,
    roleId: role.id,
  });
  return done(interaction, `<@&${role.id}> is no longer an always-role. Members keep the role.`);
}
