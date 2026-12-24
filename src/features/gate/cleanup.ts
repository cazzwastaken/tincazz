import type { ChannelCleanup, RoleCleanup } from '../settings/cleanup.js';
import { gateClearedDetail } from './cards.js';
import { deleteGatePanel } from './panel.js';
import { clearGatePanelsUsing } from './store.js';

/** A deleted panel channel turns the Verify panel off. */
export const gateChannelCleanup: ChannelCleanup = {
  name: 'join gate channel',
  columns: ['guild_settings.gate_channel_id'],
  run: (tx, channel, now) =>
    clearGatePanelsUsing(tx, { channelId: channel.id }, now).map(({ guildId, previous }) => ({
      guildId,
      setting: 'join_gate',
      detail: gateClearedDetail('channel', previous),
    })),
};

/** A deleted verification role turns the Verify panel off and removes its message. */
export const gateRoleCleanup: RoleCleanup = {
  name: 'join gate role',
  columns: ['guild_settings.gate_role_id'],
  run: (db, role, now) =>
    clearGatePanelsUsing(db, { guildId: role.guildId, roleId: role.id }, now).map(
      ({ previous }) => {
        // The panel's button would only refuse now.
        if (previous.channelId && previous.messageId) {
          void deleteGatePanel(previous.channelId, previous.messageId);
        }
        return {
          guildId: role.guildId,
          setting: 'join_gate',
          detail: gateClearedDetail('role', previous),
        };
      },
    ),
};
