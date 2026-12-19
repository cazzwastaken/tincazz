import { container } from '@sapphire/framework';
import { type ContainerBuilder, type Guild, PermissionFlagsBits } from 'discord.js';
import { accents, card, cardReply, serverName } from '../ui/index.js';
import { type BotStanding, botStanding, permissionLines } from './preflight.js';

/** Discord gives a bot its role just after it joins, so the welcome waits to read it. */
export const welcomeDelayMs = 5_000;

const setupGuide =
  'https://github.com/cazzwastaken/tincazz/blob/main/docs/moderation.md#guided-server-setup';

/**
 * The welcome for a server the bot just joined. `server` is set for the owner's DM, which names
 * the server since it is read outside it.
 */
export function welcomeCard(
  standing: BotStanding,
  applicationId: string,
  server?: string,
): ContainerBuilder {
  return card(
    accents.brand,
    [
      server === undefined
        ? '## Thanks for adding Tincazz'
        : `## Tincazz was added to ${serverName(server)}`,
      ...(server === undefined
        ? []
        : [
            "-# This comes to you as the owner: I can't post in the server's system channel, or it has none.",
          ]),
      'Someone with **Manage Server** can run `/setup` to choose log channels and see what else to turn on. `/help` lists every command.',
      ...permissionLines(standing, applicationId),
      `-# [Server setup guide](${setupGuide})`,
    ].join('\n'),
  );
}

export type WelcomeResult = 'channel' | 'owner' | 'gone' | 'failed';

/**
 * Welcomes a server the bot just joined, once: in its system channel when the bot can post there
 * (where Discord announces joins), otherwise by DM to the owner. Never in another channel, and it
 * pings nobody.
 */
export async function welcomeGuild(guild: Guild): Promise<WelcomeResult> {
  // Removed again, or an outage, while waiting.
  if (!guild.available || !guild.client.guilds.cache.has(guild.id)) return 'gone';
  const me = await guild.members.fetchMe({ force: true }).catch(() => guild.members.me);
  const standing = botStanding(guild, me);
  const applicationId = guild.client.application.id;
  const channel = guild.systemChannel;
  if (
    channel &&
    me &&
    channel
      .permissionsFor(me)
      .has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages])
  ) {
    try {
      await channel.send({
        ...cardReply(welcomeCard(standing, applicationId)),
        allowedMentions: { parse: [] },
      });
      return 'channel';
    } catch {
      container.logger.warn(`Welcome: could not post in the system channel of ${guild.id}`);
    }
  }
  try {
    await guild.client.users.send(guild.ownerId, {
      ...cardReply(welcomeCard(standing, applicationId, guild.name)),
      allowedMentions: { parse: [] },
    });
    return 'owner';
  } catch {
    container.logger.warn(`Welcome: could not DM the owner of ${guild.id}`);
    return 'failed';
  }
}

/** Welcomes a server the bot just joined (`guildCreate`), after `welcomeDelayMs`. */
export function scheduleWelcome(guild: Guild): void {
  setTimeout(() => {
    void welcomeGuild(guild).catch(() =>
      container.logger.warn(`Welcome: could not welcome server ${guild.id}`),
    );
  }, welcomeDelayMs).unref();
}
