import {
  DiscordAPIError,
  type Guild,
  type GuildMember,
  PermissionFlagsBits,
  RESTJSONErrorCodes,
} from 'discord.js';

const kick = [PermissionFlagsBits.KickMembers, 'Kick Members'] as const;
const ban = [PermissionFlagsBits.BanMembers, 'Ban Members'] as const;
const timeout = [PermissionFlagsBits.ModerateMembers, 'Moderate Members'] as const;
const staff = [PermissionFlagsBits.ManageMessages, kick[0], ban[0], timeout[0]];
/** Whoever may have made any case, channel actions included; the case's own check comes after. */
const caseEditors = [...staff, PermissionFlagsBits.ManageChannels, PermissionFlagsBits.ManageRoles];
const unknownModerator = "I couldn't check your server permissions. No action was taken.";

export const nativeMemberPermissions = {
  kick,
  ban,
  unban: ban,
  timeout,
  untimeout: timeout,
} as const;

export type NativeMemberAction = keyof typeof nativeMemberPermissions;
export type MemberWriteAction = NativeMemberAction | 'warn' | 'note' | 'revoke-warning';
export type MemberAction = MemberWriteAction | 'case' | 'history' | 'edit-case';

export function isNativeMemberAction(action: MemberAction): action is NativeMemberAction {
  return Object.hasOwn(nativeMemberPermissions, action);
}

/** Refuses a staff member who couldn't be read or is timed out, whatever they want to do. */
export function timedOutModerator(actor: GuildMember | undefined): string | undefined {
  if (!actor) return unknownModerator;
  return (actor.communicationDisabledUntilTimestamp ?? 0) > Date.now()
    ? "You can't use staff commands while you're timed out."
    : undefined;
}

/** Checks a current member, either freshly fetched or as last observed by the gateway. */
export function moderatorProblem(actor: GuildMember | undefined, action: MemberAction) {
  const timedOut = timedOutModerator(actor);
  if (timedOut || !actor) return timedOut;
  if (isNativeMemberAction(action)) {
    const [permission, name] = nativeMemberPermissions[action];
    if (!actor.permissions.has(permission)) return `You need **${name}** in this server.`;
  } else if (action === 'edit-case') {
    if (!actor.permissions.any(caseEditors)) {
      return 'You need **Manage Messages**, **Kick Members**, **Ban Members**, **Moderate Members**, **Manage Channels**, or **Manage Roles** in this server.';
    }
  } else if (!actor.permissions.any(staff)) {
    return 'You need **Manage Messages**, **Kick Members**, **Ban Members**, or **Moderate Members** in this server.';
  }
  return undefined;
}

export async function authorizeModerator(
  guild: Guild,
  actorId: string,
  action: MemberAction,
): Promise<GuildMember | string> {
  // The member API refreshes role membership; the guild API refreshes the owner and role table.
  const actor = await Promise.all([
    guild.members.fetch({ user: actorId, force: true }),
    guild.fetch(),
  ]).then(
    ([member]) => member,
    () => undefined,
  );
  return actor ? (moderatorProblem(actor, action) ?? actor) : unknownModerator;
}

/** Null is confirmed absence. Other failures never permit an ID-only ban or unban. */
export async function fetchModerationTarget(guild: Guild, id: string) {
  try {
    return await guild.members.fetch({ user: id, force: true });
  } catch (error) {
    return error instanceof DiscordAPIError &&
      error.status === 404 &&
      error.code === RESTJSONErrorCodes.UnknownMember
      ? null
      : undefined;
  }
}

/** Why the actor or the bot may not act on this member, as a code. */
export type HierarchyProblem = 'actor' | 'bot' | 'administrator';

export function hierarchyProblem(
  actor: GuildMember,
  bot: GuildMember,
  target: GuildMember,
  action: MemberWriteAction,
  ownerId: string,
): HierarchyProblem | undefined {
  const highest = target.roles.highest;
  if (actor.id !== ownerId && highest.comparePositionTo(actor.roles.highest) >= 0) return 'actor';
  if (highest.comparePositionTo(bot.roles.highest) >= 0) return 'bot';
  if (
    (action === 'timeout' || action === 'untimeout') &&
    target.permissions.has(PermissionFlagsBits.Administrator)
  ) {
    return 'administrator';
  }
  return undefined;
}

const hierarchyText: Record<HierarchyProblem, string> = {
  actor: "That member's highest role is at or above yours.",
  bot: "That member's highest role is at or above mine.",
  administrator: "Discord doesn't allow timeouts for members with Administrator.",
};

export function targetHierarchyProblem(
  actor: GuildMember,
  bot: GuildMember,
  target: GuildMember,
  action: MemberWriteAction,
  ownerId: string,
): string | undefined {
  const problem = hierarchyProblem(actor, bot, target, action, ownerId);
  return problem && hierarchyText[problem];
}
