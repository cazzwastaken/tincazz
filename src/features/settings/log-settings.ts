import type { Guild, NewsChannel, TextChannel } from 'discord.js';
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
import { deleteSyncedCard } from '../ui/card-sync.js';
import { accents, card, cardReply } from '../ui/index.js';
import { logChannelAlreadySet, messageLogsLabels } from './cards.js';
import { logChannelProblem } from './channels.js';
import { logChannelId, messageLogsMode, setLogChannel, setMessageLogsMode } from './store.js';

export type LogRoute = LogKind | 'all';
export type LogDestination = Pick<
  TextChannel | NewsChannel,
  'id' | 'type' | 'permissionsFor' | 'send'
>;
export type LogSettingsResult = { ok: boolean; text: string };

interface Context {
  db: Db;
  guildId: string;
  guild: Guild | null;
  actorId: string;
}

export const invalidLogChannel = 'Pick a text or announcement channel in this server.';
const refused = (text: string): LogSettingsResult => ({ ok: false, text });

/** `mod`, `mod and config`, `mod, config and economy`. */
function listText(items: LogKind[]): string {
  return items.length <= 1
    ? (items[0] ?? '')
    : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
}

/** Post a provisional notice before setting the requested log routes in one transaction. */
export async function updateLogDestination(
  { db, guildId, guild, actorId }: Context,
  route: LogRoute,
  resolveChannel: () => LogDestination | undefined,
  warn: (message: string, error: unknown) => void,
): Promise<LogSettingsResult> {
  const channel = resolveChannel();
  if (!channel) return refused(invalidLogChannel);
  const { id } = channel;
  const conflict = () =>
    isHoneypotChannel(db, guildId, id)
      ? honeypotTaken(id, 'a log channel')
      : isGateChannel(db, guildId, id)
        ? gateChannelTaken(id, 'a log channel')
        : undefined;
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

  const me = guild?.members.me;
  const problem = me
    ? logChannelProblem(channel, me)
    : "I couldn't read my permissions in this server.";
  if (problem) return refused(problem);

  const names = listText(kinds);
  let sent: { id: string };
  try {
    sent = await channel.send(
      cardReply(
        card(accents.brand, `This channel now receives ${names} logs. Set by <@${actorId}>.`),
      ),
    );
  } catch (error) {
    warn(`Could not confirm log channel ${id}`, error);
    return refused(`I couldn't post in <#${id}>, so nothing changed.`);
  }

  let committed = false;
  try {
    // Another settings command can claim the channel or update a route while Discord is posting.
    const finalConflict = conflict();
    if (finalConflict) return refused(finalConflict);
    const current = resolveChannel();
    if (current?.id !== id) return refused(invalidLogChannel);
    const bot = guild?.members.me;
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

/** Change message logging deliberately, preserving its audit route and audience checks. */
export function updateMessageLogging(
  { db, guildId, guild, actorId }: Context,
  value: string | null | undefined,
): LogSettingsResult {
  const mode = messageLogsModes.find((choice) => choice === value);
  if (!mode) return refused('Pick one of the message logging modes.');
  const now = Date.now();
  const from = setMessageLogsMode(db, guildId, mode, now);
  if (from === mode) return refused(`Message logging is already **${messageLogsLabels[mode]}**.`);
  void logConfig(guildId, { type: 'message_logs_mode_changed', actorId, from, to: mode }, now);
  const description =
    mode === 'off'
      ? ''
      : mode === 'metadata'
        ? ' Deleted messages are logged without their text when their author is known; edits are not logged.'
        : ' Edits and deletions are logged with message text when available. Keep the mod log private.';
  const modLog = logChannelId(db, guildId, 'mod');
  const coverage =
    mode === 'off'
      ? ''
      : messageLogCoverageText(modLog, modLog && guild ? messageLogCoverage(db, guild) : undefined);
  return {
    ok: true,
    text: `Message logging is now **${messageLogsLabels[mode]}**.${description}${coverage}`,
  };
}
