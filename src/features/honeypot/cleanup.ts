import type { ChannelCleanup } from '../settings/cleanup.js';
import { clearHoneypotChannelEverywhere } from './store.js';

/** A deleted honeypot channel clears the honeypot (and its card and name rotation). */
export const honeypotChannelCleanup: ChannelCleanup = {
  name: 'honeypot channel',
  columns: ['guild_settings.honeypot_channel_id'],
  run: (tx, channel, now) =>
    clearHoneypotChannelEverywhere(tx, channel.id, now).map((guildId) => ({
      guildId,
      setting: 'honeypot',
      detail: 'honeypot channel was deleted',
    })),
};
