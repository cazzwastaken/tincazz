import type { Guild } from 'discord.js';
import type { DbOrTx } from '../../db/index.js';
import { clip } from '../moderation/staff-text.js';
import { guildTicketCategories, ticketPanelList } from './store.js';

/** An autocomplete choice: Discord shows at most 25, each name at most 100 characters. */
export interface TicketChoice {
  name: string;
  value: number;
}

const shown = 25;

function matching(choices: TicketChoice[], query: string): TicketChoice[] {
  const wanted = query.trim().toLowerCase();
  return choices.filter(({ name }) => name.toLowerCase().includes(wanted)).slice(0, shown);
}

/** The server's ticket panels for a `panel` option: "Title (#channel)". */
export function ticketPanelChoices(db: DbOrTx, guild: Guild, query: string): TicketChoice[] {
  return matching(
    ticketPanelList(db, guild.id).map((panel) => {
      const channel = guild.channels.cache.get(panel.channelId)?.name ?? 'deleted channel';
      return { name: clip(`${panel.title} (#${channel})`, 100), value: panel.id };
    }),
    query,
  );
}

/** The server's ticket types for a `category` option: "Panel › Label". */
export function ticketCategoryChoices(db: DbOrTx, guild: Guild, query: string): TicketChoice[] {
  const titles = new Map(ticketPanelList(db, guild.id).map((panel) => [panel.id, panel.title]));
  return matching(
    guildTicketCategories(db, guild.id).map((category) => ({
      name: clip(`${titles.get(category.panelId) ?? '?'} › ${category.label}`, 100),
      value: category.id,
    })),
    query,
  );
}
