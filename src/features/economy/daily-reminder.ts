import type { ContainerBuilder } from 'discord.js';
import type { Db } from '../../db/index.js';
import { createdCard, messageLink, pendingReminders, saveReminder } from '../reminders/index.js';
import { serverName } from '../ui/index.js';
import { streakState } from './streak.js';
import { dayMs } from './time.js';
import { findWallet } from './wallets.js';

export const dailyReminderText = {
  lead: 'Your daily is ready.',
  stale: 'Your daily is ready now: claim it with `/daily`.',
  duplicate: 'You already have this reminder.',
  cancel: 'Cancel it with `/remind cancel`.',
} as const;

export interface DailyReminderRequest {
  guildId: string;
  /** The server's name, as Discord gives it: the DM says which server's daily is ready. */
  server: string;
  userId: string;
  channelId: string;
  /** The daily card, linked from the reminder. */
  messageId: string;
}

/**
 * Saves a DM reminder for when the owner's next daily opens: the next UTC midnight after today's
 * claim. The streak continues if that next claim is made within the UTC day that starts then; a
 * held freeze covers one day more, which the text adds (`streakState`: nothing can use the freeze
 * up before then). Everything comes from the wallet, never the card, so an old card cannot schedule
 * for the past. One pending reminder per server and due day: a repeated press returns it.
 */
export function setDailyReminder(
  db: Db,
  request: DailyReminderRequest,
  now: number,
): { card: ContainerBuilder } | { error: string } {
  const { guildId, userId } = request;
  const wallet = findWallet(db, guildId, userId);
  const streak = wallet && streakState(wallet, now);
  if (!wallet || !streak?.claimedToday) return { error: dailyReminderText.stale };
  const { nextAt } = streak;
  const deadline = `<t:${Math.floor((nextAt + dayMs) / 1000)}:f>`;
  const serverLink = `https://discord.com/channels/${guildId}/`;
  const existing = pendingReminders(db, userId).find(
    (row) =>
      row.target === 'dm' &&
      row.intervalMs === null &&
      row.dueAt >= nextAt &&
      row.dueAt < nextAt + dayMs &&
      row.text.startsWith(dailyReminderText.lead) &&
      // A snoozed older reminder can be due that day too, but it states a passed deadline.
      row.text.includes(deadline) &&
      row.sourceUrl?.startsWith(serverLink),
  );
  if (existing) return { card: createdCard(existing, dailyReminderText.duplicate) };

  const saved = saveReminder(
    db,
    // A DM reminder is never logged, so `via` only has to name a way of setting one.
    'menu',
    {
      userId,
      text: `${dailyReminderText.lead} Claim it before ${deadline} to keep your ${streak.live}-day streak in ${serverName(request.server)}.${wallet.streakFreeze ? ' Your streak freeze covers one missed day.' : ''}`,
      sourceUrl: messageLink(guildId, request.channelId, request.messageId),
      target: 'dm',
      guildId: null,
      channelId: null,
      delayMs: nextAt - now,
      intervalMs: null,
    },
    dailyReminderText.cancel,
  );
  return saved.ok ? { card: saved.card } : { error: saved.error };
}
