import { staffText } from '../moderation/staff-text.js';
import type { ChannelCleanup, RoleCleanup } from '../settings/cleanup.js';
import { rolePanelCards, rolePanelKey } from './panel.js';
import { deleteRolePanelsIn, getRolePanel, removeRolePanelRole } from './store.js';

/** A deleted channel takes its panels with it; members keep the roles they picked. */
export const rolePanelChannelCleanup: ChannelCleanup = {
  name: 'role panels',
  columns: ['role_panels.channel_id'],
  run: (tx, channel) =>
    deleteRolePanelsIn(tx, channel.id).map(({ guildId, title }) => ({
      guildId,
      setting: 'role_panel',
      detail: `The role panel **${staffText(title)}** was deleted with its channel. Members keep the roles they picked. Make a new one with \`/rolepanels panel create\`.`,
    })),
};

/** A deleted role goes off its panel, and the posted card is redrawn without it. */
export const rolePanelRoleCleanup: RoleCleanup = {
  name: 'role panel roles',
  columns: ['role_panel_roles.role_id'],
  run: (db, { guildId, id }) => {
    const removed = removeRolePanelRole(db, guildId, id);
    if (!removed) return [];
    rolePanelCards.scheduleRefresh(rolePanelKey(guildId, removed.panelId));
    const title = getRolePanel(db, guildId, removed.panelId)?.title ?? 'deleted panel';
    return [
      {
        guildId,
        setting: 'role_panel_role',
        detail: `The role was deleted, so **${staffText(removed.label)}** is off the role panel **${staffText(title)}**.`,
      },
    ];
  },
};
