import type { Guild } from 'discord.js';
import type { DbOrTx } from '../../db/index.js';
import { clip } from '../moderation/staff-text.js';
import { guildRolePanelRoles, rolePanelList } from './store.js';

/** Discord shows at most 25 choices, each name at most 100 characters. */
const shown = 25;

function matching<T extends { name: string }>(choices: T[], query: string): T[] {
  const wanted = query.trim().toLowerCase();
  return choices.filter(({ name }) => name.toLowerCase().includes(wanted)).slice(0, shown);
}

/** The server's role panels for a `panel` option: "Title (#channel)". */
export function rolePanelChoices(db: DbOrTx, guild: Guild, query: string) {
  return matching(
    rolePanelList(db, guild.id).map((panel) => {
      const channel = guild.channels.cache.get(panel.channelId)?.name ?? 'deleted channel';
      return { name: clip(`${panel.title} (#${channel})`, 100), value: panel.id };
    }),
    query,
  );
}

/** The roles on the server's panels for a `role` option: "Panel › Label", its value the role ID. */
export function rolePanelRoleChoices(db: DbOrTx, guild: Guild, query: string) {
  const titles = new Map(rolePanelList(db, guild.id).map((panel) => [panel.id, panel.title]));
  return matching(
    guildRolePanelRoles(db, guild.id).map((role) => ({
      name: clip(`${titles.get(role.panelId) ?? '?'} › ${role.label}`, 100),
      value: role.roleId,
    })),
    query,
  );
}
