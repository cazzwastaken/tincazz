import { ChannelType, type Guild } from 'discord.js';
import { appealsChannelId, countOpenAppeals } from '../appeals/index.js';
import { applyAppealsChannel } from '../appeals/settings-command.js';
import {
  authorizedGuild,
  type LogSettingsResult,
  type SettingsWriteContext,
} from '../settings/log-settings.js';
import { quickStartTickets, ticketModeText } from '../tickets/index.js';
import { type AppealsDraft, setupSnowflake, type TicketsDraft } from './custom-ids.js';

/**
 * The optional pages' own changes: turning ban appeals on and creating a first ticket panel. Each
 * rechecks Manage Server on a fresh member, then runs the same checks and log line as its command.
 */

export const ticketPanelChannelTypes = [ChannelType.GuildText] as const;
export const appealsChannelTypes = [ChannelType.GuildText, ChannelType.GuildAnnouncement] as const;

/** A chosen channel of one of `types` in this server, or undefined when it isn't one. */
export function setupChannelChoice(
  guild: Guild,
  id: string | undefined,
  types: readonly ChannelType[],
): string | undefined {
  if (!id || !setupSnowflake.test(id)) return;
  const channel = guild.channels.cache.get(id);
  return channel?.guildId === guild.id && types.includes(channel.type) ? channel.id : undefined;
}

/** A chosen role of this server other than `@everyone`, or undefined when it isn't one. */
export function setupRoleChoice(guild: Guild, id: string | undefined): string | undefined {
  if (!id || id === guild.id || !setupSnowflake.test(id)) return;
  return guild.roles.cache.get(id)?.id;
}

/** The tickets page's Create button: the panel `/tickets setup` posts. */
export async function createSetupTicketPanel(
  context: SettingsWriteContext,
  { mode, channelId, roleId }: Required<TicketsDraft>,
): Promise<LogSettingsResult> {
  const guild = await authorizedGuild(context);
  if (typeof guild === 'string') return { ok: false, text: guild, unauthorized: true };
  const result = await quickStartTickets(
    guild,
    context.actorId,
    { channelId, staffRoleId: roleId, mode },
    Date.now(),
  );
  if (!result.ok) return { ok: false, text: result.reason };
  return {
    ok: true,
    text: [
      `Tickets are on. Members open them from the panel in <#${channelId}> as ${ticketModeText[mode]} that only they and <@&${roleId}> see.`,
      '-# Next, if you like: `/tickets config transcripts` keeps a transcript of every closed ticket, `/tickets question add` asks questions before a ticket opens and `/tickets category add` offers more kinds of tickets.',
    ].join('\n'),
  };
}

/** The moderation page's appeals button: what `/settings appeals set` changes. */
export async function applySetupAppeals(
  context: SettingsWriteContext,
  { channelId, roleId }: AppealsDraft & { channelId: string },
): Promise<LogSettingsResult> {
  const guild = await authorizedGuild(context);
  if (typeof guild === 'string') return { ok: false, text: guild, unauthorized: true };
  const { db } = context;
  const previous = appealsChannelId(db, guild.id);
  const result = await applyAppealsChannel(
    guild,
    context.actorId,
    channelId,
    roleId ?? null,
    Date.now(),
  );
  if (!result.ok) return { ok: false, text: result.reason };
  // Open appeals stay where they were posted; say so only when the channel moved away from some.
  const left = previous && previous !== channelId ? countOpenAppeals(db, guild.id, previous) : 0;
  return {
    ok: true,
    text: [
      `Ban appeals are on: they are posted in <#${channelId}>, where members with **Ban Members** accept or deny them.${roleId ? ` Each new appeal pings <@&${roleId}>.` : ''}`,
      'Ban DMs are now sent by default and carry an **Appeal** button (staff can still pass `notify:false`). A banned user can appeal each ban once.',
      ...(left > 0
        ? [
            `${left} open appeal${left === 1 ? ' stays' : 's stay'} in <#${previous}> and can still be decided there.`,
          ]
        : []),
      '-# Keep the channel staff-only: appeals show ban reasons and what the banned user wrote.',
    ].join('\n'),
  };
}
