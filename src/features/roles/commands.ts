import {
  type ButtonInteraction,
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
import { rolePanelRoleTaken } from '../role-panels/store.js';
import { botFacts, roleFacts } from '../settings/autorole.js';
import { settingsNeedsManageServer } from '../settings/cards.js';
import { logChannelId } from '../settings/store.js';
import { shopRoleTaken } from '../shop/role-store.js';
import { type ConfirmAction, confirmPrompt, holdConfirm } from '../ui/confirm.js';
import { accents, card, cardReply } from '../ui/index.js';
import { isRunActive, queueRetroRun, startRoleRun } from './bulk.js';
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
 * The caller from a freshly fetched member, or the refusal when they can't be fetched or lack a
 * required permission server-wide.
 */
export async function callerOf(
  guild: Guild,
  userId: string,
  ...required: Requirement[]
): Promise<Caller | string> {
  const member = await guild.members.fetch({ user: userId, force: true }).catch(() => undefined);
  if (!member) return "I couldn't check your permissions. Try again.";
  const missing = required.find(([permission]) => !member.permissions.has(permission));
  if (missing) return missing[1];
  return {
    highest: member.roles.highest.position,
    isOwner: guild.ownerId === userId,
    permissions: member.permissions.bitfield,
  };
}

/** Defers, then reads the caller (`callerOf`). Answers and returns undefined on a refusal. */
export async function fetchCaller(
  interaction: ChatInputCommandInteraction,
  guild: Guild,
  ...required: Requirement[]
): Promise<Caller | undefined> {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const caller = await callerOf(guild, interaction.user.id, ...required);
  if (typeof caller !== 'string') return caller;
  await refuse(interaction, caller);
  return undefined;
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

/** A `/role add-all` or `remove-all` waiting for Confirm. */
interface RoleRunRequest {
  roleId: string;
  action: 'add' | 'remove';
  target: RoleTarget;
}

const runBusy = 'A role run is already going in this server. Try again when it finishes.';

/** Why `userId` can't start the run now, or undefined. Asked at the command and again at Confirm. */
async function roleRunProblem(
  db: Db,
  guild: Guild,
  userId: string,
  { roleId, action }: RoleRunRequest,
): Promise<string | undefined> {
  const caller = await callerOf(guild, userId, manageRoles);
  if (typeof caller === 'string') return caller;
  if (isQuarantined(db, guild.id, userId)) return quarantinedStaffText(db, guild.id);
  const problem = problemWith(db, guild, roleId, caller, `${action}-all`);
  if (problem) return problem;
  return isRunActive(guild.id) ? runBusy : undefined;
}

const everyTarget = {
  humans: 'every member who is not a bot',
  bots: 'every bot',
  both: 'every member and bot',
} as const satisfies Record<RoleTarget, string>;

/** What the prompt says: the role, the action, who it reaches and the most that can change. */
export function roleRunPromptLines(
  { roleId, action, target }: RoleRunRequest,
  memberCount: number,
): string[] {
  const adding = action === 'add';
  return [
    `**${adding ? 'Add' : 'Remove'} <@&${roleId}> ${adding ? 'to' : 'from'} ${everyTarget[target]}?**`,
    `This server has ${memberCount.toLocaleString('en-US')} members, bots included: that is the most this can change. Whoever ${adding ? 'already has' : "doesn't have"} the role is skipped.`,
    'It changes one member at a time, so a large server takes a while, and it is not undone in one step. The mod log shows the result.',
  ];
}

/** Confirm on the prompt: every check again, then the run starts. */
export const roleRunConfirm: ConfirmAction<RoleRunRequest> = {
  kind: 'role',
  async run(interaction: ButtonInteraction<'cached'>, request, db) {
    const { guild } = interaction;
    const actorId = interaction.user.id;
    const problem = await roleRunProblem(db, guild, actorId, request);
    if (problem) return { ok: false, text: problem };
    const result = startRoleRun({ guild, ...request, actorId, retro: false });
    if (result === 'busy') return { ok: false, text: runBusy };
    const hint = logChannelId(db, guild.id, 'mod')
      ? ''
      : ' No mod log is set, so set one with `/settings logs set` to see it.';
    return { ok: true, text: `Started. The mod log shows the result.${hint}` };
  },
};

/** `/role add-all|remove-all`: nothing changes until the caller confirms the prompt. */
async function changeEveryone(
  interaction: ChatInputCommandInteraction,
  { db }: RoleCommandDeps,
  action: 'add' | 'remove',
) {
  const guild = interaction.guild as Guild;
  const role = interaction.options.getRole('role', true) as Role;
  const target = (interaction.options.getString('target') ?? 'humans') as RoleTarget;
  const request: RoleRunRequest = { roleId: role.id, action, target };
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  // Checked now so the prompt is not offered in vain, and again at Confirm.
  const problem = await roleRunProblem(db, guild, interaction.user.id, request);
  if (problem) return refuse(interaction, problem);
  const expiresAt = holdConfirm(roleRunConfirm, interaction.id, {
    guildId: guild.id,
    actorId: interaction.user.id,
    data: request,
  });
  return interaction.editReply(
    cardReply(
      confirmPrompt('role', interaction.id, {
        lines: roleRunPromptLines(request, guild.memberCount),
        label: action === 'add' ? 'Add the role' : 'Remove the role',
        expiresAt,
      }),
    ),
  );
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
    gateRoleTaken(db, guild.id, role.id, 'an always-role') ??
    rolePanelRoleTaken(db, guild.id, role.id, 'an always-role') ??
    shopRoleTaken(db, guild.id, role.id, 'an always-role');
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
