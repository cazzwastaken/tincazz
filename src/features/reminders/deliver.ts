import { container } from '@sapphire/framework';
import {
  type Client,
  type ContainerBuilder,
  DiscordAPIError,
  type GuildMember,
  RESTJSONErrorCodes,
} from 'discord.js';
import { cardReply } from '../ui/index.js';
import { channelBlocker } from './access.js';
import { deliveredCard, type ReminderFallback } from './cards.js';
import type { Reminder } from './store.js';

/**
 * How a fire went. `sent-last`: a recurring channel reminder came by DM instead, which stops it.
 * `terminal`: Discord refused for good (closed DMs, unknown user, ...). `transient`: try again.
 */
export type DeliveryResult = 'sent' | 'sent-last' | 'terminal' | 'transient';

/** A refusal that will not change on retry: a 4xx other than a timeout or rate limit. */
function isTerminal(error: unknown): boolean {
  return (
    error instanceof DiscordAPIError &&
    error.status >= 400 &&
    error.status < 500 &&
    error.status !== 408 &&
    error.status !== 429
  );
}

/** An error's code for the process log: never its message, which can carry the request body. */
function errorCode(error: unknown): string {
  return error instanceof DiscordAPIError ? `${error.code}/${error.status}` : 'no code';
}

interface FireNonce {
  nonce: string;
  enforceNonce: true;
}

/**
 * The nonce of one fire: the same on every retry, so Discord answers one whose first send went
 * through but looked failed with that message instead of a second. Discord remembers nonces for a
 * few minutes only, which covers the first retries. The DM a channel reminder falls back to is
 * another message. At most 22 characters (Discord allows 25) for any row ID and time.
 */
function fireNonce(row: Reminder, scheduledAt: number, fallback: boolean): FireNonce {
  const nonce = `r${row.id.toString(36)}-${scheduledAt.toString(36)}${fallback ? 'd' : ''}`;
  return { nonce, enforceNonce: true };
}

/** A channel post of a fire: pings the owner and nobody else, whatever the text holds. */
function channelPayload(row: Reminder, view: ContainerBuilder, nonce: FireNonce) {
  return { ...cardReply(view), ...nonce, allowedMentions: { users: [row.userId] } };
}

async function sendDm(
  client: Client,
  row: Reminder,
  view: ContainerBuilder,
  nonce: FireNonce,
): Promise<'sent' | 'terminal' | 'transient'> {
  try {
    const dm = await client.users.createDM(row.userId);
    // A DM keeps the client's mention default.
    await dm.send({ ...cardReply(view), ...nonce });
    return 'sent';
  } catch (error) {
    container.logger.warn(`Reminder #${row.id}: DM failed (${errorCode(error)})`);
    return isTerminal(error) ? 'terminal' : 'transient';
  }
}

/** Posts a channel reminder where it was set, or says why it has to go by DM instead. */
async function postInChannel(
  client: Client,
  row: Reminder,
  view: ContainerBuilder,
  nonce: FireNonce,
): Promise<'sent' | 'transient' | ReminderFallback> {
  const guild = row.guildId === null ? undefined : client.guilds.cache.get(row.guildId);
  // An outage (or a server not yet streamed in at startup) is not a departure: retry later.
  if (guild && !guild.available) return 'transient';
  const channel = row.channelId === null ? undefined : client.channels.cache.get(row.channelId);
  if (
    !guild ||
    !channel ||
    channel.isDMBased() ||
    channel.guildId !== guild.id ||
    (channel.isThread() && channel.archived) ||
    !channel.isSendable()
  ) {
    return 'gone';
  }
  const me = guild.members.me;
  if (!me) return 'bot';
  let owner: GuildMember | null;
  try {
    owner = await guild.members.fetch(row.userId);
  } catch (error) {
    if (!isTerminal(error)) {
      container.logger.warn(`Reminder #${row.id}: member fetch failed (${errorCode(error)})`);
      return 'transient';
    }
    owner = null;
  }
  const blocker = channelBlocker(channel, owner, me);
  if (blocker) return blocker;
  try {
    await channel.send(channelPayload(row, view, nonce));
    return 'sent';
  } catch (error) {
    container.logger.warn(`Reminder #${row.id}: channel send failed (${errorCode(error)})`);
    if (!isTerminal(error)) return 'transient';
    return error instanceof DiscordAPIError && error.code === RESTJSONErrorCodes.UnknownChannel
      ? 'gone'
      : 'bot';
  }
}

/**
 * Delivers one claimed fire. A channel reminder that cannot be posted (the channel is gone, the
 * bot or the owner cannot post, the owner is timed out or left, or Discord refuses the send) comes
 * by DM with a line saying why; a recurring one then stops (`sent-last`). `scheduledAt` is the
 * fire's `dueAt` before the claim, for the "late by" line and the send's nonce.
 */
export async function deliverReminder(
  client: Client,
  claimed: Reminder,
  scheduledAt: number,
  now: number,
): Promise<DeliveryResult> {
  const lateMs = now - scheduledAt;
  const view = (fallback: ReminderFallback | null, last: boolean) =>
    deliveredCard(claimed, { lateMs, fallback, last, now });
  const nonce = fireNonce(claimed, scheduledAt, false);
  if (claimed.target === 'dm') return sendDm(client, claimed, view(null, false), nonce);

  const posted = await postInChannel(client, claimed, view(null, false), nonce);
  if (posted === 'sent' || posted === 'transient') return posted;
  const recurring = claimed.intervalMs !== null;
  const sent = await sendDm(
    client,
    claimed,
    view(posted, recurring),
    fireNonce(claimed, scheduledAt, true),
  );
  if (sent !== 'sent') return sent;
  return recurring ? 'sent-last' : 'sent';
}
