import type { ChannelCleanup, RoleCleanup } from '../settings/cleanup.js';
import { appealsDeletedDetail } from './cards.js';
import {
  clearAppealsChannelEverywhere,
  clearAppealsPingRoleIf,
  countOpenAppeals,
} from './store.js';

/** A deleted appeals channel turns ban appeals off; the notice counts the cards lost with it. */
export const appealsChannelCleanup: ChannelCleanup = {
  name: 'appeals channel',
  columns: ['guild_settings.appeals_channel_id'],
  run: (tx, channel, now) =>
    clearAppealsChannelEverywhere(tx, channel.id, now).map((guildId) => ({
      guildId,
      setting: 'appeals',
      detail: (db) => appealsDeletedDetail(countOpenAppeals(db, guildId, channel.id)),
    })),
};

/** A deleted role stops being pinged for new appeals. */
export const appealsRoleCleanup: RoleCleanup = {
  name: 'appeals ping role',
  columns: ['guild_settings.appeals_ping_role_id'],
  run: (db, role, now) =>
    clearAppealsPingRoleIf(db, role.guildId, role.id, now)
      ? [
          {
            guildId: role.guildId,
            setting: 'appeals_ping_role',
            detail: 'role was deleted (new ban appeals ping nobody)',
          },
        ]
      : [],
};
