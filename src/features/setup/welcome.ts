import { fileURLToPath } from 'node:url';
import { container } from '@sapphire/framework';
import {
  ActionRowBuilder,
  AttachmentBuilder,
  AuditLogEvent,
  ButtonBuilder,
  ButtonStyle,
  type ContainerBuilder,
  type Guild,
  type GuildMember,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  type MessageActionRowComponentBuilder,
  PermissionFlagsBits,
  SeparatorBuilder,
  TextDisplayBuilder,
} from 'discord.js';
import { accents, card, cardReply, serverName, withFiles } from '../ui/index.js';
import { welcomeControls } from './custom-ids.js';
import { type BotStanding, botStanding, permissionLines, standingHasProblem } from './preflight.js';
import { presetSelect } from './quick.js';

/** Discord gives a bot its role just after it joins, so the welcome waits to read it. */
export const welcomeDelayMs = 5_000;

const setupGuide =
  'https://github.com/cazzwastaken/tincazz/blob/main/docs/moderation.md#guided-server-setup';

const banner = fileURLToPath(new URL('../../../assets/onboarding/welcome.png', import.meta.url));

interface WelcomeOptions {
  /** Set for the owner's DM, which names the server since it is read outside it. */
  server?: string;
  /** Whether the banner can be attached. */
  image: boolean;
}

/**
 * The welcome for a server the bot just joined. In the server it has controls that open a private
 * setup card for whoever presses them with Manage Server; a DM has none, since setup needs the
 * server.
 */
export function welcomeCard(
  standing: BotStanding,
  applicationId: string,
  { server, image }: WelcomeOptions,
): ContainerBuilder {
  const body = card(
    accents.brand,
    (server === undefined
      ? [
          "## 👋 Hey, I'm Tincazz",
          "Pick what this server is for and I'll suggest a setup. It takes about 30 seconds, and you can change anything later.",
          '-# Only members with **Manage Server** can set me up. Everyone else can use `/help`.',
        ]
      : [
          `## 👋 Tincazz was added to ${serverName(server)}`,
          'Run `/setup` there to turn on AI chat, staff logs and more in about 30 seconds. `/help` lists every command.',
          "-# This comes to you as the owner: I can't post in the server's system channel, or it has none.",
        ]
    ).join('\n'),
  );
  if (image) {
    body.addMediaGalleryComponents(
      new MediaGalleryBuilder().addItems(
        new MediaGalleryItemBuilder()
          .setURL('attachment://welcome.png')
          .setDescription(
            'Thanks for adding Tincazz: AI chat, games, moderation, tickets and giveaways',
          ),
      ),
    );
    withFiles(body, new AttachmentBuilder(banner, { name: 'welcome.png' }));
  }
  if (standingHasProblem(standing)) {
    body.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(permissionLines(standing, applicationId).join('\n')),
    );
  }
  if (server !== undefined) {
    return body.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`-# [Server setup guide](${setupGuide})`),
    );
  }
  return body
    .addActionRowComponents(
      new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
        presetSelect(welcomeControls.use),
      ),
    )
    .addSeparatorComponents(new SeparatorBuilder())
    .addActionRowComponents(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(welcomeControls.quick)
          .setLabel('Quick setup')
          .setEmoji('🚀')
          .setStyle(ButtonStyle.Primary),
        new ButtonBuilder()
          .setCustomId(welcomeControls.more)
          .setLabel('More options')
          .setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setLabel('Guide').setURL(setupGuide).setStyle(ButtonStyle.Link),
      ),
    );
}

/** Who added the bot, when the audit log can be read. */
async function addedBy(guild: Guild, me: GuildMember): Promise<string | undefined> {
  if (!me.permissions.has(PermissionFlagsBits.ViewAuditLog)) return;
  try {
    const { entries } = await guild.fetchAuditLogs({ type: AuditLogEvent.BotAdd, limit: 5 });
    return entries.find(({ targetId }) => targetId === me.id)?.executorId ?? undefined;
  } catch {
    // The welcome goes out without the mention.
    return;
  }
}

export type WelcomeResult = 'channel' | 'owner' | 'gone' | 'failed';

/**
 * Welcomes a server the bot just joined, once: in its system channel when the bot can post there
 * (where Discord announces joins), otherwise by DM to the owner. Never in another channel, and it
 * pings only the person who added the bot.
 */
export async function welcomeGuild(guild: Guild): Promise<WelcomeResult> {
  // Removed again, or an outage, while waiting.
  if (!guild.available || !guild.client.guilds.cache.has(guild.id)) return 'gone';
  const me = await guild.members.fetchMe({ force: true }).catch(() => guild.members.me);
  const standing = botStanding(guild, me);
  const applicationId = guild.client.application.id;
  const channel = guild.systemChannel;
  const allowed = channel && me ? channel.permissionsFor(me) : undefined;
  if (
    channel &&
    me &&
    allowed?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages])
  ) {
    const adder = await addedBy(guild, me);
    const reply = cardReply(
      welcomeCard(standing, applicationId, { image: allowed.has(PermissionFlagsBits.AttachFiles) }),
    );
    try {
      await channel.send({
        ...reply,
        components: [
          ...(adder ? [new TextDisplayBuilder().setContent(`<@${adder}>`)] : []),
          ...reply.components,
        ],
        allowedMentions: { parse: [], users: adder ? [adder] : [] },
      });
      return 'channel';
    } catch {
      container.logger.warn(`Welcome: could not post in the system channel of ${guild.id}`);
    }
  }
  try {
    await guild.client.users.send(guild.ownerId, {
      ...cardReply(welcomeCard(standing, applicationId, { server: guild.name, image: true })),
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
