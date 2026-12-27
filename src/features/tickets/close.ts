import { container } from '@sapphire/framework';
import {
  AttachmentBuilder,
  ChannelType,
  type ContainerBuilder,
  type Guild,
  type ThreadChannel,
} from 'discord.js';
import type { Db } from '../../db/index.js';
import { freshCardPermissions } from '../appeals/card-history.js';
import { plainText } from '../moderation/staff-text.js';
import { cardReply, withFiles } from '../ui/index.js';
import { untrackTicket } from './activity.js';
import { ticketClosedCard, ticketClosedDm, ticketTranscriptCard } from './cards.js';
import { ticketTranscriptChannelProblem } from './checks.js';
import { ticketLimits } from './config.js';
import { findTicketPlace, refreshTicketHeader, type TicketPlace } from './header.js';
import {
  beginTicketClose,
  closingTickets,
  finishTicketCloseRow,
  getTicket,
  getTicketCategory,
  type Ticket,
  ticketSettings,
} from './store.js';
import {
  collectTranscript,
  discordRefused,
  type Transcript,
  transcriptHeader,
} from './transcript.js';

export interface CloseRequest {
  /** Who closed it; null when the bot did on its own (inactivity, the opener left). */
  closedBy: string | null;
  reason: string | null;
  /** Auto-close: only if nobody wrote after this time. */
  quietSince?: number;
}

export type CloseResult = { ok: true; text: string } | { ok: false; reason: string };

/** How far a close got in this process, so a retry doesn't post or send anything twice. */
interface Progress {
  running: boolean;
  /** Whether the transcript reached the transcript channel; unset until that is settled. */
  posted?: boolean;
  /** Whether the DM went out; unset until it was tried. */
  notified?: boolean;
  /** The last message of the ticket in a transcript that was delivered. */
  covered?: string;
  /** Whether a locked thread's closing note was posted. */
  noted?: boolean;
}

const closes = new WeakMap<Db, Map<string, Progress>>();

function progressOf(db: Db) {
  let found = closes.get(db);
  if (!found) {
    found = new Map();
    closes.set(db, found);
  }
  return found;
}

export const ticketAlreadyClosed = 'That ticket is already closed.';
export const ticketClosing = "That ticket is already closing: I'll finish it as soon as I can.";

/**
 * Posts the transcript only while its channel is still staff-only; whether it was posted. Throws
 * when Discord didn't answer, so the close is tried again.
 */
async function postTranscript(guild: Guild, channelId: string, card: ContainerBuilder) {
  try {
    const channel = await guild.channels.fetch(channelId, { force: true });
    if (
      channel?.guildId !== guild.id ||
      (channel.type !== ChannelType.GuildText && channel.type !== ChannelType.GuildAnnouncement)
    ) {
      return false;
    }
    const fresh = await freshCardPermissions(guild);
    if (!fresh) throw new Error('Could not read the current permissions');
    if (ticketTranscriptChannelProblem(channel, fresh.me, fresh.everyone)) return false;
    await channel.send({ ...cardReply(card), allowedMentions: { parse: [] } });
    return true;
  } catch (error) {
    if (!discordRefused(error)) throw error;
    container.logger.warn(`Tickets: could not post a transcript in guild ${guild.id}`, error);
    return false;
  }
}

/** DMs the opener, giving up after `dmTimeoutMs`; whether the DM went out. */
async function tellOpener(guild: Guild, userId: string, card: ContainerBuilder): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<false>((resolve) => {
    timer = setTimeout(resolve, ticketLimits.dmTimeoutMs, false);
  });
  const send = Promise.resolve()
    .then(() => guild.client.users.fetch(userId))
    .then((user) => user.send(cardReply(card)))
    .then(
      () => true,
      () => false,
    );
  try {
    return await Promise.race([send, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Retires a closed thread ticket: its card shows the close, then it is locked and archived. Throws
 * when Discord didn't answer the lock, so the close is tried again.
 */
async function retireThread(
  db: Db,
  guild: Guild,
  ticket: Ticket,
  thread: ThreadChannel,
  progress: Progress,
) {
  // Discord refuses edits in an archived thread, and a quiet ticket archives itself after a week
  // (the ones auto-close finds), or staff archive it by hand: reopen it first, or its first
  // message keeps Claim and Close.
  if (thread.archived) {
    try {
      await thread.setArchived(false, `Ticket #${ticket.id} closing`);
    } catch (error) {
      if (!discordRefused(error)) throw error;
    }
  }
  await refreshTicketHeader(db, guild, ticket, thread);
  if (!progress.noted) {
    try {
      await thread.send({
        ...cardReply(ticketClosedCard(ticket, 'The ticket is locked and archived.')),
        allowedMentions: { parse: [] },
      });
      progress.noted = true;
    } catch {
      // Locking still keeps the ticket closed without the note.
    }
  }
  try {
    await thread.edit({ locked: true, archived: true, reason: `Ticket #${ticket.id} closed` });
  } catch (error) {
    if (!discordRefused(error)) throw error;
    container.logger.warn(
      `Tickets: could not lock ticket #${ticket.id} in guild ${guild.id}`,
      error,
    );
  }
}

/** Keeps a channel whose transcript was not saved, and says so in it. */
async function keepChannel(db: Db, guild: Guild, ticket: Ticket, channel: TicketPlace) {
  await refreshTicketHeader(db, guild, ticket, channel);
  await channel
    .send({
      ...cardReply(
        ticketClosedCard(
          ticket,
          "I couldn't save its transcript, so this channel stays: staff delete it once they've kept what they need.",
        ),
      ),
      allowedMentions: { parse: [] },
    })
    .catch(() => undefined);
}

/** Deletes a closed channel ticket; throws when Discord didn't answer. */
async function deleteChannel(guild: Guild, ticket: Ticket, channel: TicketPlace) {
  try {
    await channel.delete(`Ticket #${ticket.id} closed`);
  } catch (error) {
    if (!discordRefused(error)) throw error;
    container.logger.warn(
      `Tickets: could not delete ticket #${ticket.id} in guild ${guild.id}`,
      error,
    );
  }
}

/** The transcript, or undefined when Discord refuses it; throws when Discord didn't answer. */
async function readTranscript(
  guild: Guild,
  ticket: Ticket,
  label: string,
  place: TicketPlace,
  after?: string,
) {
  const ids = [ticket.openerId, ticket.closedBy, ticket.claimedBy].filter(
    (id): id is string => id !== null,
  );
  const names = new Map(
    ids.flatMap((id) => {
      const user = guild.client.users.cache.get(id);
      return user ? [[id, user.username] as const] : [];
    }),
  );
  try {
    return await collectTranscript(
      place,
      transcriptHeader({ ticket, label, server: { id: guild.id, name: guild.name }, names }),
      after,
    );
  } catch (error) {
    if (!discordRefused(error)) throw error;
    container.logger.warn(
      `Tickets: could not read ticket #${ticket.id} in guild ${guild.id}`,
      error,
    );
    return undefined;
  }
}

const transcriptFile = (name: string, { text }: Transcript) =>
  new AttachmentBuilder(Buffer.from(text, 'utf8'), { name });

/** Posts a transcript with its summary card; see `postTranscript`. */
function publishTranscript(
  guild: Guild,
  channelId: string,
  ticket: Ticket,
  label: string,
  transcript: Transcript,
  fileName: string,
) {
  const { messages, truncated } = transcript;
  const card = ticketTranscriptCard({ ticket, label, messages, truncated, fileName });
  return postTranscript(guild, channelId, withFiles(card, transcriptFile(fileName, transcript)));
}

/** DMs the opener that the ticket closed, with the transcript when there is one. */
function dmOpener(
  guild: Guild,
  ticket: Ticket,
  label: string,
  transcript: Transcript | undefined,
  fileName: string,
) {
  const dm = ticketClosedDm(guild.name, ticket, label, transcript ? fileName : undefined);
  return tellOpener(
    guild,
    ticket.openerId,
    transcript ? withFiles(dm, transcriptFile(fileName, transcript)) : dm,
  );
}

/**
 * Before a retried delete: saves what was written after the delivered transcript, to the transcript
 * channel, or by DM when there is none. False when the channel must be kept instead.
 */
async function saveNewer(
  db: Db,
  guild: Guild,
  ticket: Ticket,
  label: string,
  channel: TicketPlace,
  progress: Progress,
  after: string,
): Promise<boolean> {
  const { transcriptChannelId } = ticketSettings(db, guild.id);
  const newer = await readTranscript(guild, ticket, label, channel, after);
  if (!newer) return !transcriptChannelId;
  if (!newer.lastId) return true;
  const fileName = `ticket-${ticket.id}-more.txt`;
  if (!transcriptChannelId) {
    await dmOpener(guild, ticket, label, newer, fileName);
  } else if (
    !(await publishTranscript(guild, transcriptChannelId, ticket, label, newer, fileName))
  ) {
    return false;
  }
  progress.covered = newer.lastId;
  return true;
}

/** Everything a `closing` ticket still needs, then `closed`. Throws when it must be retried. */
async function completeClose(
  db: Db,
  guild: Guild,
  ticket: Ticket,
  progress: Progress,
): Promise<CloseResult> {
  const label = getTicketCategory(db, guild.id, ticket.categoryId)?.label ?? 'Ticket';
  const found = ticket.channelId ? await findTicketPlace(guild, ticket.channelId) : 'gone';
  const place = found === 'gone' ? undefined : found;
  const { transcriptChannelId } = ticketSettings(db, guild.id);
  const unposted = transcriptChannelId !== undefined && progress.posted === undefined;
  /** What an earlier run delivered: people may have written since. */
  const earlier = progress.covered;
  const transcript =
    place && (unposted || progress.notified === undefined)
      ? await readTranscript(guild, ticket, label, place)
      : undefined;
  const fileName = `ticket-${ticket.id}.txt`;

  if (unposted && transcript) {
    progress.posted = await publishTranscript(
      guild,
      transcriptChannelId,
      ticket,
      label,
      transcript,
      fileName,
    );
  }
  progress.notified ??= await dmOpener(guild, ticket, label, transcript, fileName);
  if (transcript?.lastId) progress.covered = transcript.lastId;

  const lines = [`Closed ticket #${ticket.id}.`];
  if (transcriptChannelId) {
    lines.push(
      progress.posted
        ? `Its transcript is in <#${transcriptChannelId}>.`
        : `I couldn't post its transcript in <#${transcriptChannelId}>.`,
    );
  }
  if (!progress.notified) lines.push("I couldn't DM the member.");
  if (place?.isThread()) {
    await retireThread(db, guild, ticket, place, progress);
  } else if (place) {
    // Deleting would lose the only copy of the conversation: staff delete it once they've saved it.
    let keep = transcriptChannelId !== undefined && !progress.posted;
    if (!keep && earlier) {
      keep = !(await saveNewer(db, guild, ticket, label, place, progress, earlier));
    }
    if (keep) {
      await keepChannel(db, guild, ticket, place);
      lines.push('I kept its channel so nothing is lost: delete it once you no longer need it.');
    } else {
      await deleteChannel(guild, ticket, place);
    }
  }
  finishTicketCloseRow(db, guild.id, ticket.id);
  return { ok: true, text: lines.join(' ') };
}

/**
 * Runs what is left of a `closing` ticket's close, one run at a time per ticket. Undefined when
 * there is nothing to do here: it is not closing, or a run of it is under way. When Discord doesn't
 * answer, the ticket stays `closing` for the next run. Never throws.
 */
async function resumeTicketClose(
  db: Db,
  guild: Guild,
  ticketId: number,
): Promise<CloseResult | undefined> {
  const all = progressOf(db);
  const key = `${guild.id}:${ticketId}`;
  const progress = all.get(key) ?? { running: false };
  if (progress.running) return undefined;
  progress.running = true;
  all.set(key, progress);
  try {
    const ticket = getTicket(db, guild.id, ticketId);
    if (ticket?.status !== 'closing') {
      all.delete(key);
      return undefined;
    }
    const result = await completeClose(db, guild, ticket, progress);
    all.delete(key);
    return result;
  } catch (error) {
    container.logger.warn(
      `Tickets: could not finish closing ticket #${ticketId} in guild ${guild.id}; will retry`,
      error,
    );
    return {
      ok: true,
      text: `Ticket #${ticketId} is closing, but Discord didn't answer: I'll finish it within the hour.`,
    };
  } finally {
    progress.running = false;
  }
}

/**
 * Finishes the closes a restart or a Discord error cut off, one at a time, in the servers the bot
 * is in. Never throws.
 */
export async function resumeTicketCloses(
  db: Db,
  guilds: { get(id: string): Guild | undefined },
): Promise<void> {
  try {
    for (const { guildId, id } of closingTickets(db)) {
      const guild = guilds.get(guildId);
      if (guild?.available) await resumeTicketClose(db, guild, id);
    }
  } catch (error) {
    container.logger.error('Tickets: could not resume closing tickets', error);
  }
}

/**
 * Closes an open ticket; the first close wins. It is `closing` until done: its transcript goes to
 * the transcript channel (while that is staff-only) and to the opener by DM, then a thread is
 * locked and archived, or a channel deleted, unless its transcript could not be posted, so nothing
 * said in it is lost. Never throws.
 */
export async function closeTicket(
  db: Db,
  guild: Guild,
  ticket: Pick<Ticket, 'id'>,
  request: CloseRequest,
  now: number,
): Promise<CloseResult> {
  const reason = request.reason ? plainText(request.reason, ticketLimits.reasonMax) || null : null;
  const closing = beginTicketClose(
    db,
    guild.id,
    ticket.id,
    { closedBy: request.closedBy, reason, quietSince: request.quietSince },
    now,
  );
  if (!closing) {
    const status = getTicket(db, guild.id, ticket.id)?.status;
    if (status === 'open') return { ok: false, reason: 'Someone just wrote in that ticket.' };
    return { ok: false, reason: status === 'closing' ? ticketClosing : ticketAlreadyClosed };
  }
  if (closing.channelId) untrackTicket(closing.channelId);
  return (
    (await resumeTicketClose(db, guild, closing.id)) ?? { ok: false, reason: ticketAlreadyClosed }
  );
}
