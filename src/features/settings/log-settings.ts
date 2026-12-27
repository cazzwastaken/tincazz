import { ChannelType, type Guild, type Message, PermissionFlagsBits } from 'discord.js';
import type { Db } from '../../db/index.js';
import { messageLogsModes } from '../../db/schema.js';
import { gateChannelTaken, isGateChannel } from '../gate/index.js';
import { honeypotTaken, isHoneypotChannel } from '../honeypot/index.js';
import {
  type ConfigEvent,
  configLogCard,
  type LogKind,
  logConfig,
  logKinds,
  sendLog,
} from '../logs/index.js';
import { type MessageLogCoverage, messageLogCoverage } from '../moderation/message-audience.js';
import { rolePanelChannelTaken } from '../role-panels/store.js';
import { isTicketPanelChannel, ticketPanelTaken } from '../tickets/store.js';
import { deleteSyncedCard } from '../ui/card-sync.js';
import { accents, card, cardReply } from '../ui/index.js';
import { logChannelAlreadySet, messageLogsLabels } from './cards.js';
import { logChannelProblem } from './channels.js';
import {
  logChannelId,
  messageLogsMode,
  setJoinLogs,
  setLogChannel,
  setMessageLogsMode,
} from './store.js';

export type LogRoute = LogKind | 'all';
export type LogSettingsResult =
  { ok: true; text: string } | { ok: false; text: string; unauthorized?: true };

/** Who is changing settings, and how to read the server again, for `authorizedGuild`. */
export interface SettingsWriteContext {
  db: Db;
  actorId: string;
  getGuild: () => Guild | null;
  manageServerText: string;
}

export const invalidLogChannel = 'Pick a text or announcement channel in this server.';
const refused = (text: string): LogSettingsResult => ({ ok: false, text });

export function resolveLogDestination(guild: Guild | null, id: string) {
  if (!guild?.available) return;
  const channel = guild.channels.cache.get(id);
  if (channel?.guildId !== guild.id) return;
  if (channel.type === ChannelType.GuildText || channel.type === ChannelType.GuildAnnouncement)
    return channel;
}

/**
 * Refresh role membership, plus the guild's owner and role definitions, before a write: the guild
 * when the actor still has Manage Server, otherwise the refusal to show.
 */
export async function authorizedGuild({
  getGuild,
  actorId,
  manageServerText,
}: SettingsWriteContext): Promise<Guild | string> {
  const guild = getGuild();
  const cannotVerify = "I couldn't check your server permissions. No settings changed.";
  if (!guild?.available) return cannotVerify;
  try {
    const [actor] = await Promise.all([
      guild.members.fetch({ user: actorId, force: true }),
      guild.fetch(),
    ]);
    if (getGuild() !== guild || !guild.available) return cannotVerify;
    return actor.permissions.has(PermissionFlagsBits.ManageGuild) ? guild : manageServerText;
  } catch {
    return cannotVerify;
  }
}

/** `mod`, `mod and config`, `mod, config and economy`. */
function listText(items: LogKind[]): string {
  return items.length <= 1
    ? (items[0] ?? '')
    : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
}

/** Post a provisional notice before setting the requested log routes in one transaction. */
export async function updateLogDestination(
  context: SettingsWriteContext,
  route: LogRoute,
  channelId: string,
  warn: (message: string) => void,
): Promise<LogSettingsResult> {
  const guild = await authorizedGuild(context);
  if (typeof guild === 'string') return { ok: false, text: guild, unauthorized: true };
  const { db, actorId } = context;
  const guildId = guild.id;
  const channel = resolveLogDestination(guild, channelId);
  if (!channel) return refused(invalidLogChannel);
  const { id } = channel;
  const conflict = () =>
    isHoneypotChannel(db, guildId, id)
      ? honeypotTaken(id, 'a log channel')
      : isGateChannel(db, guildId, id)
        ? gateChannelTaken(id, 'a log channel')
        : isTicketPanelChannel(db, guildId, id)
          ? ticketPanelTaken(id, 'a log channel')
          : rolePanelChannelTaken(db, guildId, id, 'a log channel');
  const blocked = conflict();
  if (blocked) return refused(blocked);

  const asked = route === 'all' ? logKinds : [route];
  const previous = asked.map((kind) => logChannelId(db, guildId, kind));
  const kinds = asked.filter((_, i) => previous[i] !== id);
  const unchanged = () =>
    refused(
      route === 'all' ? `<#${id}> already receives every log.` : logChannelAlreadySet(route, id),
    );
  if (kinds.length === 0) return unchanged();

  const me = guild.members.me;
  const problem = me
    ? logChannelProblem(channel, me)
    : "I couldn't read my permissions in this server.";
  if (problem) return refused(problem);

  const names = listText(kinds);
  let sent: Message;
  try {
    sent = await channel.send(
      cardReply(
        card(
          accents.brand,
          `Checking this channel for ${names} logs. Settings have not changed yet.`,
        ),
      ),
    );
  } catch {
    warn(`Could not confirm log channel ${id}`);
    return refused(`I couldn't post in <#${id}>, so nothing changed.`);
  }

  let committed = false;
  try {
    const authorized = await authorizedGuild(context);
    if (typeof authorized === 'string') {
      return { ok: false, text: authorized, unauthorized: true };
    }
    // Another settings command can claim the channel or update a route while Discord is posting.
    const finalConflict = conflict();
    if (finalConflict) return refused(finalConflict);
    const current = resolveLogDestination(authorized, id);
    if (current?.id !== id) return refused(invalidLogChannel);
    const bot = authorized.members.me;
    const finalProblem = bot
      ? logChannelProblem(current, bot)
      : "I couldn't read my permissions in this server.";
    if (finalProblem) return refused(finalProblem);
    const latest = asked.map((kind) => logChannelId(db, guildId, kind));
    if (latest.every((destination) => destination === id)) return unchanged();
    if (latest.some((destination, i) => destination !== previous[i])) {
      return refused(
        'The log routes changed while I was posting. Check the current destinations and try again.',
      );
    }

    const now = Date.now();
    const audit = logChannelId(db, guildId, 'config');
    const events = db.transaction((tx) =>
      kinds.map(
        (kind): ConfigEvent => ({
          type: 'log_channel_set',
          actorId,
          kind,
          fromChannelId: setLogChannel(tx, guildId, kind, id, now),
          toChannelId: id,
        }),
      ),
    );
    committed = true;
    // The destination's confirmation is the notice if config is already there. A moved config
    // log tells its old channel, including when all three routes move together.
    if (audit && audit !== id) {
      for (const event of events) void sendLog(audit, configLogCard(event, now));
    }
    const copying = kinds.includes('mod') ? messageLogsMode(db, guildId) : 'off';
    const warning =
      copying === 'off'
        ? ''
        : ` Message logging is on (**${messageLogsLabels[copying]}**) and now posts there: check who can read it.`;
    const already = asked.length > kinds.length ? ' The others were already there.' : '';
    try {
      await sent.edit(
        cardReply(
          card(accents.brand, `This channel was set to receive ${names} logs by <@${actorId}>.`),
        ),
      );
    } catch {
      warn(`Could not update log channel confirmation in ${id}`);
    }
    return {
      ok: true,
      text: `Set the ${names} log${kinds.length > 1 ? 's' : ''} to <#${id}>.${already}${warning}`,
    };
  } finally {
    if (!committed) void deleteSyncedCard(id, sent.id, 'Log channel confirmation');
  }
}

export function messageLogCoverageText(modLog: string | undefined, coverage?: MessageLogCoverage) {
  if (!modLog) return ' Set a mod log with `/settings logs set` to receive these logs.';
  if (!coverage) return '';
  const { checked, passing, whyNone } = coverage;
  return (
    (checked > 0
      ? `\n**${passing} of ${checked}** text channels pass the privacy check and are logged.`
      : '') + (whyNone ? `\n⚠️ ${whyNone}` : '')
  );
}

/** Turns the join and leave log on or off. */
export async function updateJoinLogs(
  context: SettingsWriteContext,
  enabled: boolean,
): Promise<LogSettingsResult> {
  const guild = await authorizedGuild(context);
  if (typeof guild === 'string') return { ok: false, text: guild, unauthorized: true };
  const { db, actorId } = context;
  const now = Date.now();
  const state = enabled ? 'on' : 'off';
  if (setJoinLogs(db, guild.id, enabled, now) === enabled) {
    return refused(`The join and leave log is already **${state}**.`);
  }
  void logConfig(guild.id, { type: 'join_logs_toggled', actorId, enabled }, now);
  const how = enabled
    ? ' The mod log gets a card for each join and leave, and one summary for the rest of a burst. Kicks and bans keep their own cards.'
    : '';
  const missing =
    enabled && !logChannelId(db, guild.id, 'mod')
      ? '\n⚠️ Set a mod log with `/settings logs set` to receive these logs.'
      : '';
  return { ok: true, text: `The join and leave log is now **${state}**.${how}${missing}` };
}

/** Change message logging deliberately, preserving its audit route and audience checks. */
export async function updateMessageLogging(
  context: SettingsWriteContext,
  value: string | null | undefined,
): Promise<LogSettingsResult> {
  const mode = messageLogsModes.find((choice) => choice === value);
  if (!mode) return refused('Pick one of the message logging modes.');
  const guild = await authorizedGuild(context);
  if (typeof guild === 'string') return { ok: false, text: guild, unauthorized: true };
  const { db, actorId } = context;
  const guildId = guild.id;
  const now = Date.now();
  const from = setMessageLogsMode(db, guildId, mode, now);
  if (from === mode) return refused(`Message logging is already **${messageLogsLabels[mode]}**.`);
  void logConfig(guildId, { type: 'message_logs_mode_changed', actorId, from, to: mode }, now);
  const description =
    mode === 'off'
      ? ''
      : mode === 'metadata'
        ? ' Deleted messages are logged without their text when their author is known; edits are not logged.'
        : ' Edits and deletions include available text, links and files. Give the bot Attach Files in the mod log. Keep the mod log private.';
  const modLog = logChannelId(db, guildId, 'mod');
  const coverage =
    mode === 'off'
      ? ''
      : messageLogCoverageText(modLog, modLog ? messageLogCoverage(db, guild) : undefined);
  return {
    ok: true,
    text: `Message logging is now **${messageLogsLabels[mode]}**.${description}${coverage}`,
  };
}
