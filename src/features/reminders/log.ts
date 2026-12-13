import { logMod } from '../logs/send.js';
import type { Reminder } from './store.js';

/**
 * Logs a new channel reminder to the mod log: the bot posts its text later and moderators never
 * saw it. DM reminders are never logged. Fire-and-forget: it never blocks or fails the reminder.
 */
export function logReminderCreated(row: Reminder, via: 'slash' | 'prefix' | 'menu'): void {
  if (row.target !== 'channel' || !row.guildId || !row.channelId) return;
  // A rejection is swallowed without logging it: a Discord error can carry the reminder's text.
  void Promise.resolve(
    logMod(row.guildId, {
      type: 'reminder_created',
      userId: row.userId,
      reminderId: row.id,
      channelId: row.channelId,
      dueAt: row.dueAt,
      intervalMs: row.intervalMs,
      via,
      sourceUrl: row.sourceUrl,
      text: row.text,
    }),
  ).catch(() => {});
}
