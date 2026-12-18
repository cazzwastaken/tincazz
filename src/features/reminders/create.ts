import type { GuildBasedChannel, GuildMember } from 'discord.js';
import type { Db } from '../../db/index.js';
import { channelBlocker } from './access.js';
import { createdCard } from './cards.js';
import { remindMessages } from './inputs.js';
import { logReminderCreated } from './log.js';
import { createReminder, type NewReminder } from './store.js';

/** What blocks a channel reminder at creation: who cannot post, and the reply's text. */
export interface ChannelProblem {
  kind: 'owner' | 'bot';
  message: string;
}

/** What blocks a channel reminder at creation; null when it can be posted. `prefix` is the server's. */
export function channelProblem(
  channel: GuildBasedChannel | null,
  owner: GuildMember | null,
  me: GuildMember | null,
  prefix: string,
): ChannelProblem | null {
  const bot = { kind: 'bot', message: remindMessages.botCannotPost(prefix) } as const;
  // An uncached channel or bot member could not be posted in at delivery either.
  if (!channel || !me) return bot;
  const blocker = channelBlocker(channel, owner, me);
  if (blocker === 'bot') return bot;
  if (blocker === 'owner') return { kind: 'owner', message: remindMessages.youCannotPost(prefix) };
  return null;
}

export type SavedReminder =
  | { ok: true; card: ReturnType<typeof createdCard> }
  | { ok: false; error: string };

/**
 * The one place a reminder is created, for every way of setting one: the cap, the mod log of a
 * channel reminder (after the insert commits) and the reply card, with `note` as an extra line.
 */
export function saveReminder(
  db: Db,
  via: 'slash' | 'prefix' | 'menu',
  input: NewReminder,
  note?: string,
): SavedReminder {
  const result = createReminder(db, input, Date.now());
  if (!result.ok) return { ok: false, error: remindMessages.cap };
  logReminderCreated(result.reminder, via);
  return { ok: true, card: createdCard(result.reminder, note) };
}
