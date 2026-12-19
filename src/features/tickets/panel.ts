import { container } from '@sapphire/framework';
import type { TicketPanelStyle } from '../../db/schema.js';
import { deleteSyncedCard, syncedCards } from '../ui/card-sync.js';
import { ticketPanelCard } from './cards.js';
import { ticketLimits } from './config.js';
import {
  getTicketPanel,
  setTicketPanelMessage,
  type TicketCategory,
  ticketCategoryList,
  ticketPanelKeys,
  ticketPanelList,
} from './store.js';

const label = 'Ticket panel';

interface PanelState {
  channelId?: string;
  messageId?: string;
  guildId: string;
  id: number;
  title: string;
  description: string;
  style: TicketPanelStyle;
  categories: TicketCategory[];
}

/** A panel's sync key. */
export const ticketPanelKey = (guildId: string, panelId: number) => `${guildId}:${panelId}`;

function parseKey(key: string) {
  const [guildId = '', panelId = ''] = key.split(':');
  return { guildId, panelId: Number(panelId) };
}

function read(key: string): PanelState {
  const { guildId, panelId } = parseKey(key);
  const panel = getTicketPanel(container.db, guildId, panelId);
  if (!panel) {
    return { guildId, id: panelId, title: '', description: '', style: 'buttons', categories: [] };
  }
  return {
    channelId: panel.channelId,
    ...(panel.messageId ? { messageId: panel.messageId } : {}),
    guildId,
    id: panelId,
    title: panel.title,
    description: panel.description,
    style: panel.style,
    categories: ticketCategoryList(container.db, guildId, panelId),
  };
}

/** Every ticket panel, kept posted: edited on changes, re-posted when deleted, checked at startup. */
export const ticketPanels = syncedCards<PanelState>({
  label,
  read,
  render: (state) => ticketPanelCard(state, state.categories),
  store: (key, current, messageId, now) => {
    const { guildId, panelId } = parseKey(key);
    return setTicketPanelMessage(
      container.db,
      guildId,
      panelId,
      { channelId: current.channelId, previous: current.messageId },
      messageId,
      now,
    );
  },
  keys: () =>
    ticketPanelKeys(container.db).map(({ guildId, panelId }) => ticketPanelKey(guildId, panelId)),
  guildOf: (key) => parseKey(key).guildId,
  keysIn: (guildId) =>
    ticketPanelList(container.db, guildId).map((panel) => ticketPanelKey(guildId, panel.id)),
  debounceMs: ticketLimits.panelDebounceMs,
  readyStaggerMs: ticketLimits.readyStaggerMs,
});

/** Best-effort delete of a panel's old message; never throws. */
export const deleteTicketPanelCard = (channelId: string, messageId: string) =>
  deleteSyncedCard(channelId, messageId, label);
