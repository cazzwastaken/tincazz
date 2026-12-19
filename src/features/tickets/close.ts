import { container } from '@sapphire/framework';
import {
  AttachmentBuilder,
  type ContainerBuilder,
  type Guild,
  type TextChannel,
  type ThreadChannel,
} from 'discord.js';
import type { Db } from '../../db/index.js';
import { fetchCardChannel, freshCardPermissions } from '../appeals/card-history.js';
import { plainText } from '../moderation/staff-text.js';
import { cardReply, withFiles } from '../ui/index.js';
import { untrackTicket } from './activity.js';
import { ticketClosedCard, ticketClosedDm, ticketTranscriptCard } from './cards.js';
import { ticketTranscriptChannelProblem } from './checks.js';
import { ticketLimits } from './config.js';
import { refreshTicketHeader, ticketPlace } from './header.js';
import { closeTicketRow, getTicketCategory, type Ticket, ticketSettings } from './store.js';
import { collectTranscript, type Transcript, transcriptHeader } from './transcript.js';

export interface CloseRequest {
  /** Who closed it; null when the bot did on its own (inactivity, the opener left). */
  closedBy: string | null;
  reason: string | null;
}

export type CloseResult = { ok: true; text: string } | { ok: false; reason: string };

export const ticketAlreadyClosed = 'That ticket is already closed.';

/** Posts the transcript only while its channel is still staff-only; whether it was posted. */
async function postTranscript(guild: Guild, channelId: string, card: ContainerBuilder) {
  try {
    const [channel, fresh] = await Promise.all([
      fetchCardChannel(guild, channelId),
      freshCardPermissions(guild),
    ]);
    if (typeof channel === 'string' || !fresh) return false;
    if (ticketTranscriptChannelProblem(channel, fresh.me, fresh.everyone)) return false;
    await channel.send({ ...cardReply(card), allowedMentions: { parse: [] } });
    return true;
  } catch (error) {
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

/** Retires a closed thread ticket: its card shows the close, then it is locked and archived. */
async function retireThread(db: Db, guild: Guild, ticket: Ticket, thread: ThreadChannel) {
  // Discord refuses edits in an archived thread, and a quiet ticket archives itself after a week
  // (the ones auto-close finds): reopen it first, or its first message keeps Claim and Close.
  if (thread.archived) {
    await thread.setArchived(false, `Ticket #${ticket.id} closing`).catch(() => undefined);
  }
  await refreshTicketHeader(db, guild, ticket, thread);
  try {
    await thread.send({
      ...cardReply(ticketClosedCard(ticket, 'The ticket is locked and archived.')),
      allowedMentions: { parse: [] },
    });
  } catch {
    // Locking still keeps the ticket closed without the note.
  }
  await thread
    .edit({ locked: true, archived: true, reason: `Ticket #${ticket.id} closed` })
    .catch((error: unknown) => {
      container.logger.warn(
        `Tickets: could not lock ticket #${ticket.id} in guild ${guild.id}`,
        error,
      );
    });
}

async function readTranscript(
  guild: Guild,
  ticket: Ticket,
  label: string,
  place: ThreadChannel | TextChannel,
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
    );
  } catch (error) {
    container.logger.warn(
      `Tickets: could not read ticket #${ticket.id} in guild ${guild.id}`,
      error,
    );
    return undefined;
  }
}

/**
 * Closes an open ticket; the first close wins. Its transcript goes to the transcript channel (while
 * that is staff-only) and to the opener by DM. A thread is then locked and archived; a channel is
 * deleted, unless its transcript could not be posted, so nothing said in it is lost. Never throws.
 */
export async function closeTicket(
  db: Db,
  guild: Guild,
  ticket: Pick<Ticket, 'id'>,
  request: CloseRequest,
  now: number,
): Promise<CloseResult> {
  const reason = request.reason ? plainText(request.reason, ticketLimits.reasonMax) || null : null;
  const closed = closeTicketRow(
    db,
    guild.id,
    ticket.id,
    { closedBy: request.closedBy, reason },
    now,
  );
  if (!closed) return { ok: false, reason: ticketAlreadyClosed };
  if (closed.channelId) untrackTicket(closed.channelId);
  const label = getTicketCategory(db, guild.id, closed.categoryId)?.label ?? 'Ticket';
  const place = closed.channelId ? await ticketPlace(guild, closed.channelId) : undefined;
  const transcript: Transcript | undefined = place
    ? await readTranscript(guild, closed, label, place)
    : undefined;
  const fileName = `ticket-${closed.id}.txt`;
  const file = (text: string) =>
    new AttachmentBuilder(Buffer.from(text, 'utf8'), { name: fileName });

  const { transcriptChannelId } = ticketSettings(db, guild.id);
  let posted = false;
  if (transcriptChannelId && transcript) {
    const card = ticketTranscriptCard({
      ticket: closed,
      label,
      messages: transcript.messages,
      truncated: transcript.truncated,
      fileName,
    });
    posted = await postTranscript(
      guild,
      transcriptChannelId,
      withFiles(card, file(transcript.text)),
    );
  }
  const dm = ticketClosedDm(guild.name, closed, label, transcript ? fileName : undefined);
  const notified = await tellOpener(
    guild,
    closed.openerId,
    transcript ? withFiles(dm, file(transcript.text)) : dm,
  );

  const lines = [`Closed ticket #${closed.id}.`];
  if (transcriptChannelId) {
    lines.push(
      posted
        ? `Its transcript is in <#${transcriptChannelId}>.`
        : `I couldn't post its transcript in <#${transcriptChannelId}>.`,
    );
  }
  if (!notified) lines.push("I couldn't DM the member.");
  if (place?.isThread()) {
    await retireThread(db, guild, closed, place);
  } else if (place && transcriptChannelId && !posted) {
    // Deleting would lose the only copy of the conversation: staff delete it once they've saved it.
    await refreshTicketHeader(db, guild, closed, place);
    await place
      .send({
        ...cardReply(
          ticketClosedCard(
            closed,
            "I couldn't save its transcript, so this channel stays: staff delete it once they've kept what they need.",
          ),
        ),
        allowedMentions: { parse: [] },
      })
      .catch(() => undefined);
    lines.push('I kept its channel so nothing is lost: delete it once you no longer need it.');
  } else if (place) {
    await place.delete(`Ticket #${closed.id} closed`).catch((error: unknown) => {
      container.logger.warn(
        `Tickets: could not delete ticket #${closed.id} in guild ${guild.id}`,
        error,
      );
    });
  }
  return { ok: true, text: lines.join(' ') };
}
