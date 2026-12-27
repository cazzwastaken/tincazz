import { container } from '@sapphire/framework';
import { parseEmoji } from 'discord.js';
import { deleteSyncedCard, syncedCards } from '../ui/card-sync.js';
import { rolePanelCard } from './cards.js';
import { rolePanelLimits } from './config.js';
import {
  getRolePanel,
  type RolePanel,
  type RolePanelRole,
  rolePanelKeys,
  rolePanelList,
  rolePanelRoleList,
  setRolePanelMessage,
} from './store.js';

const label = 'Role panel';

interface PanelState {
  channelId?: string;
  messageId?: string;
  /** Undefined once the panel is deleted; then there is no channel either. */
  panel?: RolePanel;
  roles: RolePanelRole[];
}

/** A panel's sync key. */
export const rolePanelKey = (guildId: string, panelId: number) => `${guildId}:${panelId}`;

function parseKey(key: string) {
  const [guildId = '', panelId = ''] = key.split(':');
  return { guildId, panelId: Number(panelId) };
}

/** Discord refuses a whole card over a custom emoji that was deleted: show that role without it. */
function withUsableEmoji(role: RolePanelRole): RolePanelRole {
  const id = role.emoji ? parseEmoji(role.emoji)?.id : undefined;
  return id && !container.client.emojis.cache.has(id) ? { ...role, emoji: null } : role;
}

function read(key: string): PanelState {
  const { guildId, panelId } = parseKey(key);
  const panel = getRolePanel(container.db, guildId, panelId);
  if (!panel) return { roles: [] };
  return {
    channelId: panel.channelId,
    ...(panel.messageId ? { messageId: panel.messageId } : {}),
    panel,
    roles: rolePanelRoleList(container.db, guildId, panelId).map(withUsableEmoji),
  };
}

/** Every role panel, kept posted: edited on changes, re-posted when deleted, checked at startup. */
export const rolePanelCards = syncedCards<PanelState>({
  label,
  read,
  render: ({ panel, roles }) => {
    // The sync renders only a state with a channel, which comes from the panel.
    if (!panel) throw new Error('No role panel to show');
    return rolePanelCard(panel, roles);
  },
  store: (key, current, messageId, now) => {
    const { guildId, panelId } = parseKey(key);
    return setRolePanelMessage(
      container.db,
      guildId,
      panelId,
      { channelId: current.channelId, previous: current.messageId },
      messageId,
      now,
    );
  },
  keys: () =>
    rolePanelKeys(container.db).map(({ guildId, panelId }) => rolePanelKey(guildId, panelId)),
  guildOf: (key) => parseKey(key).guildId,
  keysIn: (guildId) =>
    rolePanelList(container.db, guildId).map((panel) => rolePanelKey(guildId, panel.id)),
  debounceMs: rolePanelLimits.panelDebounceMs,
  readyStaggerMs: rolePanelLimits.readyStaggerMs,
});

/** Best-effort delete of a panel's old message; never throws. */
export const deleteRolePanelCard = (channelId: string, messageId: string) =>
  deleteSyncedCard(channelId, messageId, label);
