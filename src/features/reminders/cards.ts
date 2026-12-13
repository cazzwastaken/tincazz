import { ActionRowBuilder, ButtonBuilder, ButtonStyle, type ContainerBuilder } from 'discord.js';
import { durationText } from '../duration/index.js';
import { truncateText } from '../halloffame/index.js';
import { accents, card, discordTime } from '../ui/index.js';
import { reminderLimits } from './config.js';
import { encodeReminderButton } from './custom-ids.js';
import { remindMessages } from './inputs.js';
import type { Reminder } from './store.js';

/** Why a channel reminder came by DM instead: the owner, the bot, or the channel being gone. */
export type ReminderFallback = 'owner' | 'bot' | 'gone';

const fallbackLines: Record<ReminderFallback, string> = {
  owner: 'Sent by DM, not posted in the channel: you can no longer post there.',
  bot: 'Sent by DM, not posted in the channel: Tincazz cannot post there.',
  gone: 'Sent by DM, not posted in the channel: the channel is gone.',
};

const minute = 60_000;

/** Button labels, one per `reminderLimits.snoozesMs` entry. */
const snoozeLabels = ['10m', '1h', '1d'] as const;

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
  const view = card(accents.brand, ...texts);
  if (opts.last) return view;
  const buttons =
    row.intervalMs === null
      ? reminderLimits.snoozesMs.map((_ms, preset) =>
          new ButtonBuilder()
            .setCustomId(
              encodeReminderButton({ kind: 'snooze', id: row.id, preset: preset as 0 | 1 | 2 }),
            )
            .setLabel(`Snooze ${snoozeLabels[preset]}`)
            .setStyle(ButtonStyle.Secondary),
        )
      : [
          new ButtonBuilder()
            .setCustomId(encodeReminderButton({ kind: 'stop', id: row.id }))
            .setLabel('Stop')
            .setStyle(ButtonStyle.Danger),
        ];
  return view.addActionRowComponents(new ActionRowBuilder<ButtonBuilder>().addComponents(buttons));
}

/** Discord's full date and time of `ms`, such as "13 December 2026 18:00". */
function fullTime(ms: number): string {
  return `<t:${Math.floor(ms / 1000)}:f>`;
}

function whereText(row: Reminder): string {
  return row.target === 'channel' && row.channelId ? `in <#${row.channelId}>` : 'by DM';
}

/**
 * Text on one line, cut to at most `max` UTF-16 units with an ellipsis, never inside a surrogate
 * pair or a mention: reminder previews in cards and the `/remind cancel` choices.
 */
export function oneLine(text: string, max: number): string {
  return truncateText(text.replace(/\s+/g, ' ').trim(), max);
}

/** The reminder's text on one line, cut to `max`, or its message link when it has no text. */
function shortText(row: Reminder, max: number): string {
  const line = oneLine(row.text, max);
  if (line === '') return row.sourceUrl ? `[a message](${row.sourceUrl})` : '';
  return line;
}

/** The answer to a new reminder: its number, when and where it fires, and its repeat. */
export function createdCard(row: Reminder, note?: string): ContainerBuilder {
  const lines = [
    `**Reminder #${row.id} set**`,
    `${discordTime(row.dueAt)} (${fullTime(row.dueAt)}), ${whereText(row)}`,
  ];
  if (row.intervalMs !== null) lines.push(`Repeats every ${durationText(row.intervalMs)}`);
  const text = shortText(row, 80);
  if (text !== '') lines.push(`> ${text}`);
  if (note) lines.push(note);
  return card(accents.brand, lines.join('\n'));
}

/** Discord's cap on the text of a whole Components V2 message, every text display together. */
const messageTextLimit = 4000;

/** A list row's preview is at most this long when there is room. */
const listPreviewMax = 80;

/**
 * The user's pending reminders, soonest first: number, when, where, repeat and the text cut. When
 * the rows do not fit the message's text limit with full previews (the text cut to 80, a "Remind
 * me" row's link), the previews share what the rest of the rows leave, so even a full list of the
 * longest rows fits; a link that does not fit its share names the message without the link.
 */
export function listCard(rows: Reminder[], now: number): ContainerBuilder {
  if (rows.length === 0) return card(accents.brand, remindMessages.listEmpty);
  const header = `**Your reminders** (${rows.length})`;
  const heads = rows.map((row) => {
    const when = row.dueAt <= now ? 'due now' : discordTime(row.dueAt);
    const repeat = row.intervalMs === null ? '' : `, every ${durationText(row.intervalMs)}`;
    return `**#${row.id}** ${when}, ${whereText(row)}${repeat}: `;
  });
  /** The rows with previews cut to `share`; a link is kept when it fits `linkShare`. */
  const linesWith = (share: number, linkShare: number) =>
    rows.map((row, i) => {
      const line = oneLine(row.text, share);
      if (line !== '' || !row.sourceUrl) return `${heads[i]}${line}`;
      const link = `[a message](${row.sourceUrl})`;
      return `${heads[i]}${link.length <= linkShare ? link : truncateText('a message', share)}`;
    });
  const fits = (lines: string[]) => header.length + lines.join('\n').length <= messageTextLimit;
  const full = linesWith(listPreviewMax, Number.POSITIVE_INFINITY);
  if (fits(full)) return card(accents.brand, header, full.join('\n'));
  // Each row after the first adds a newline.
  const fixed = header.length + heads.reduce((sum, head) => sum + head.length, 0) + rows.length - 1;
  const share = Math.max(0, Math.floor((messageTextLimit - fixed) / rows.length));
  return card(accents.brand, header, linesWith(Math.min(listPreviewMax, share), share).join('\n'));
}
