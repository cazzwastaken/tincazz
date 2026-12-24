import type { ChannelCleanup } from '../settings/cleanup.js';
import {
  clearHallChannelEverywhere,
  hallAllowedChannels,
  hallSettings,
  removeAllowedEverywhere,
} from './store.js';

/**
 * A deleted Hall of Fame channel clears the setting. The runner removes the entries that pointed
 * at it (raw event); the setting is cleared once, here.
 */
export const hallChannelCleanup: ChannelCleanup = {
  name: 'hall of fame channel',
  columns: ['guild_settings.hall_channel_id'],
  run: (tx, channel, now) =>
    clearHallChannelEverywhere(tx, channel.id, now).map((guildId) => ({
      guildId,
      setting: 'hall_of_fame',
      detail: 'Hall of Fame channel was deleted. Nothing is inducted until you pick a new one.',
    })),
};

/** A deleted channel or category leaves the lists the Hall of Fame may induct from. */
export const hallAllowedCleanup: ChannelCleanup = {
  name: 'hall of fame allowed channels',
  columns: ['guild_hall_allowed_channels.channel_id'],
  run: (tx, channel) =>
    removeAllowedEverywhere(tx, channel.id).map((guildId) => ({
      guildId,
      setting: 'hall_allowed',
      detail: (db) =>
        hallSettings(db, guildId).channelId !== undefined &&
        hallAllowedChannels(db, guildId).length === 0
          ? 'The last channel the Hall of Fame could induct from was deleted. Nothing is inducted until you allow another with `/settings halloffame allow`.'
          : "A deleted channel or category was removed from the Hall of Fame's allowed channels.",
    })),
};
