import type { ContainerBuilder } from 'discord.js';
import { durationText } from '../duration/index.js';
import { accents, card, discordTime } from '../ui/index.js';
import type { Reminder } from './store.js';

/** Why a channel reminder came by DM instead: the owner, the bot, or the channel being gone. */
export type ReminderFallback = 'owner' | 'bot' | 'gone';

const fallbackLines: Record<ReminderFallback, string> = {
  owner: 'Sent by DM, not posted in the channel: you can no longer post there.',
  bot: 'Sent by DM, not posted in the channel: Tincazz cannot post there.',
  gone: 'Sent by DM, not posted in the channel: the channel is gone.',
};

const minute = 60_000;

/**
 * The card a reminder is delivered with. `row` is the claimed row, so a recurring reminder's
 * `dueAt` is already its next occurrence. `last` marks a recurring reminder's final delivery.
 * The text is shown as is: the send's `allowedMentions` keeps it from pinging anyone but the owner.
 */
export function deliveredCard(
  row: Reminder,
  opts: { lateMs: number; fallback: ReminderFallback | null; last: boolean; now: number },
): ContainerBuilder {
  const details = [`Set ${discordTime(row.createdAt)}`];
  if (row.sourceUrl) details.unshift(`[Jump to the message](${row.sourceUrl})`);
  if (row.intervalMs !== null) {
    const every = durationText(row.intervalMs);
    details.push(
      opts.last
        ? `Repeated every ${every}; this was its last time, it has stopped.`
        : `Repeats every ${every}, next ${discordTime(row.dueAt)}`,
    );
  }
  if (opts.lateMs > minute) {
    details.push(`Late by ${durationText(Math.round(opts.lateMs / minute) * minute)}`);
  }
  if (opts.fallback) details.push(fallbackLines[opts.fallback]);
  const texts = [`**Reminder** for <@${row.userId}>`];
  if (row.text !== '') texts.push(row.text);
  texts.push(details.join('\n'));
  return card(accents.brand, ...texts);
}
