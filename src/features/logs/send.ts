import { container } from '@sapphire/framework';
import { type ContainerBuilder, type MessageCreateOptions, MessageFlags } from 'discord.js';
import { ModerationDispatchRefused, withModerationDispatch } from '../moderation/rest.js';
import { logChannelId } from '../settings/store.js';
import type { LogKind } from './config.js';
import { configLogCard } from './config-cards.js';
import { economyLogCard } from './economy-cards.js';
import type { ConfigEvent, EconomyEvent, ModEvent } from './events.js';
import { modLogCard } from './mod-cards.js';

/** Posts a card; returns false on failure or if a protected delivery is no longer allowed. */
export async function sendLog(
  channelId: string,
  card: ContainerBuilder,
  allow?: () => boolean,
  files?: MessageCreateOptions['files'],
): Promise<boolean> {
  try {
    const channels = container.client.channels;
    const channel = channels.cache.get(channelId) ?? (await channels.fetch(channelId));
    if (allow && !allow()) return false;
    if (!channel?.isSendable()) {
      container.logger.warn(`Log channel ${channelId} is missing or not sendable`);
      return false;
    }
    const send = () =>
      channel.send({
        components: [card],
        flags: MessageFlags.IsComponentsV2,
        allowedMentions: { parse: [], repliedUser: false },
        ...(files?.length ? { files } : {}),
      });
    if (allow) await withModerationDispatch({ allow }, send);
    else await send();
    return true;
  } catch (error) {
    if (error instanceof ModerationDispatchRefused) return false;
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

export function logConfig(guildId: string, event: ConfigEvent, now = Date.now()): Promise<boolean> {
  return deliver(guildId, 'config', () => configLogCard(event, now));
}
