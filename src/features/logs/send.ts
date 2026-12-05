import { container } from '@sapphire/framework';
import { type ContainerBuilder, MessageFlags } from 'discord.js';
import { logChannelId } from '../settings/store.js';
import { configLogCard, economyLogCard, modLogCard } from './cards.js';
import type { LogKind } from './config.js';
import type { ConfigEvent, EconomyEvent, ModEvent } from './events.js';

/** Posts a card to a channel. Never throws; returns false (and warns) on any problem. */
export async function sendLog(channelId: string, card: ContainerBuilder): Promise<boolean> {
  try {
    const channels = container.client.channels;
    const channel = channels.cache.get(channelId) ?? (await channels.fetch(channelId));
    if (!channel?.isSendable()) {
      container.logger.warn(`Log channel ${channelId} is missing or not sendable`);
      return false;
    }
    await channel.send({
      components: [card],
      flags: MessageFlags.IsComponentsV2,
      allowedMentions: { parse: [], repliedUser: false },
    });
    return true;
  } catch {
    // Discord errors can include the request body, including private content in the card.
    container.logger.warn(`Could not send to log channel ${channelId}`);
    return false;
  }
}

async function deliver(guildId: string, kind: LogKind, build: () => ContainerBuilder) {
  try {
    const channelId = logChannelId(container.db, guildId, kind);
    return channelId ? await sendLog(channelId, build()) : false;
  } catch {
    container.logger.warn(`Could not log ${kind} event`);
    return false;
  }
}

export async function logEconomy(
  guildId: string,
  event: EconomyEvent,
  now = Date.now(),
): Promise<void> {
  await deliver(guildId, 'economy', () => economyLogCard(event, now));
}

export function logMod(guildId: string, event: ModEvent, now = Date.now()): Promise<boolean> {
  return deliver(guildId, 'mod', () => modLogCard(event, now));
}

export async function logConfig(
  guildId: string,
  event: ConfigEvent,
  now = Date.now(),
): Promise<void> {
  await deliver(guildId, 'config', () => configLogCard(event, now));
}
