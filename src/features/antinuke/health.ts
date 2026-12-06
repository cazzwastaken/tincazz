import { type Guild, type GuildMember, PermissionFlagsBits } from 'discord.js';
import { antinukePermissions } from './config.js';
import { permissionNames, type RoleRef } from './report.js';
import type { AntinukeSettings } from './store.js';

/** Whether anti-nuke can work in a server, from the bot's member and the role table. */
export interface AntinukeHealth {
  /** Read from a bot member; false when the bot's member could not be read. */
  known: boolean;
  viewAuditLog: boolean;
  manageRoles: boolean;
  /** Roles with moderator permissions at or above the bot's highest role. */
  above: RoleRef[];
  /** Roles with moderator permissions an integration manages (other bots), never removable. */
  managed: RoleRef[];
  /** Moderator permissions `@everyone` holds, by name. */
  everyone: string[];
}

export function antinukeHealth(guild: Guild, bot: GuildMember | null | undefined): AntinukeHealth {
  const everyone = permissionNames(guild.roles.everyone.permissions.bitfield & antinukePermissions);
  if (!bot) {
    return {
      known: false,
      viewAuditLog: false,
      manageRoles: false,
      above: [],
      managed: [],
      everyone,
    };
  }
  const above: RoleRef[] = [];
  const managed: RoleRef[] = [];
  for (const role of guild.roles.cache.values()) {
    if (role.id === guild.id || (role.permissions.bitfield & antinukePermissions) === 0n) continue;
    // Only the bot's own managed integration role is exclusive to it; ordinary roles are shared.
    if (role.managed && role.tags?.botId === bot.id) continue;
    const ref = { id: role.id, name: role.name };
    if (role.managed) managed.push(ref);
    else if (role.comparePositionTo(bot.roles.highest) >= 0) above.push(ref);
  }
  const byPosition = (a: RoleRef, b: RoleRef) =>
    (guild.roles.cache.get(b.id)?.position ?? 0) - (guild.roles.cache.get(a.id)?.position ?? 0);
  return {
    known: true,
    viewAuditLog: bot.permissions.has(PermissionFlagsBits.ViewAuditLog),
    manageRoles: bot.permissions.has(PermissionFlagsBits.ManageRoles),
    above: above.sort(byPosition),
    managed: managed.sort(byPosition),
    everyone,
  };
}

/**
 * What stops anti-nuke from working, worst first, for `/antinuke status` and `/settings show`.
 * Empty while it is off: nothing to fix then.
 */
export function antinukeProblems(settings: AntinukeSettings, health: AntinukeHealth): string[] {
  if (!settings.enabled) return [];
  if (!health.known) return ["I couldn't read my own permissions in this server."];
  const problems: string[] = [];
  if (!health.viewAuditLog) {
    problems.push(
      "I need **View Audit Log** to see bans, kicks, prunes and deletes made outside Tincazz, so it isn't protecting the server",
    );
  }
  if (settings.mode === 'quarantine' && !health.manageRoles) {
    problems.push('I need **Manage Roles** to quarantine anyone; until then it only alerts');
  }
  if (settings.mode === 'quarantine' && health.above.length > 0) {
    problems.push(
      `${health.above.length} role${health.above.length === 1 ? '' : 's'} with moderator permissions ${health.above.length === 1 ? 'is' : 'are'} at or above mine, so I can't quarantine ${health.above.length === 1 ? 'its' : 'their'} members: move my role higher`,
    );
  }
  if (health.everyone.length > 0) {
    problems.push(`\`@everyone\` has ${health.everyone.join(', ')}: anyone can nuke`);
  }
  return problems;
}
