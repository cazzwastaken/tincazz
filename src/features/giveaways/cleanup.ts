import type { CleanupNotice, RoleCleanup } from '../settings/cleanup.js';
import { clearGiveawayRole, type GiveawayRoleSetting } from './settings.js';

const cleared = {
  manager: {
    setting: 'giveaway_manager_role',
    detail: 'role was deleted (only staff with Manage Messages host giveaways)',
  },
  ping: {
    setting: 'giveaway_ping_role',
    detail: 'role was deleted (new giveaways ping nobody unless the host picks a role)',
  },
  blocked: {
    setting: 'giveaway_blocked_role',
    detail: 'role was deleted (no longer blocked from giveaways)',
  },
} as const satisfies Record<GiveawayRoleSetting, Omit<CleanupNotice, 'guildId'>>;

/** A deleted role leaves the giveaway settings: manager role, default ping role and blocklist. */
export const giveawayRoleCleanup: RoleCleanup = {
  name: 'giveaway settings roles',
  columns: [
    'guild_settings.giveaway_manager_role_id',
    'guild_settings.giveaway_ping_role_id',
    'giveaway_blocks.target_id',
  ],
  run: (db, role, now) =>
    clearGiveawayRole(db, role.guildId, role.id, now).map((which) => ({
      guildId: role.guildId,
      ...cleared[which],
    })),
};
