import { container } from '@sapphire/framework';
import { deleteSyncedCard, syncedCard } from '../ui/card-sync.js';
import { gatePanelCard } from './cards.js';
import { gateLimits } from './config.js';
import { gatePanelGuilds, joinGate, setGatePanelMessage } from './store.js';

const label = 'Join gate panel';

/** The Verify panel, kept posted like the honeypot card. */
export const gatePanel = syncedCard({
  label,
  read: (guildId) => joinGate(container.db, guildId),
  render: gatePanelCard,
  store: (guildId, current, messageId, now) => {
    const latest = joinGate(container.db, guildId);
    if (
      latest.channelId !== current.channelId ||
      latest.roleId !== current.roleId ||
      latest.messageId !== current.messageId
    )
      return false;
    return setGatePanelMessage(container.db, guildId, current.channelId, messageId, now);
  },
  guilds: () => gatePanelGuilds(container.db),
  debounceMs: gateLimits.panelDebounceMs,
  readyStaggerMs: gateLimits.readyStaggerMs,
});

/** Best-effort delete of an old panel; never throws. */
export const deleteGatePanel = (channelId: string, messageId: string) =>
  deleteSyncedCard(channelId, messageId, label);
