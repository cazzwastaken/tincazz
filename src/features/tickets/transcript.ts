import { ComponentType, DiscordAPIError, HTTPError } from 'discord.js';
import { ticketLimits } from './config.js';
import { type Ticket, ticketAnswers } from './store.js';

/** What a transcript reads of a message. */
export interface TranscriptMessage {
  id: string;
  createdTimestamp: number;
  author: { id: string; username: string; bot: boolean };
  content: string;
  attachments: { values(): Iterable<{ name: string; url: string }> };
  embeds: readonly { title: string | null; description: string | null }[];
  stickers: { values(): Iterable<{ name: string }> };
  components: readonly { toJSON(): unknown }[];
}

/** A ticket's thread or channel, read oldest first a page at a time. */
export interface TranscriptChannel {
  messages: {
    fetch(options: {
      limit: number;
      after: string;
      cache: boolean;
    }): Promise<{ values(): Iterable<TranscriptMessage> }>;
  };
}

export interface Transcript {
  text: string;
  /** Messages it holds. */
  messages: number;
  /** Whether it stopped at the message or size bound (or a page failed) before the end. */
  truncated: boolean;
  /** The last message it holds. */
  lastId?: string;
}

const utc = (ms: number) => `${new Date(ms).toISOString().slice(0, 19).replace('T', ' ')} UTC`;

/** Snowflakes in creation order: a longer ID is newer, then by digits. */
const byId = (a: { id: string }, b: { id: string }) =>
  a.id.length - b.id.length || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** Every text display's content in a message's components (cards such as the ticket's own). */
function componentText(components: readonly { toJSON(): unknown }[]): string[] {
  const found: string[] = [];
  const walk = (node: unknown) => {
    if (typeof node !== 'object' || node === null) return;
    const {
      type,
      content,
      components: children,
      component,
      accessory,
    } = node as Record<string, unknown>;
    if (type === ComponentType.TextDisplay && typeof content === 'string') found.push(content);
    if (Array.isArray(children)) for (const child of children) walk(child);
    walk(component);
    walk(accessory);
  };
  for (const component of components) walk(component.toJSON());
  return found;
}

/** A message as transcript lines: time, author and text, then its files, embeds and stickers. */
export function transcriptEntry(message: TranscriptMessage): string {
  const author = `${message.author.username}${message.author.bot ? ' [bot]' : ''} (${message.author.id})`;
  const text = [message.content, ...componentText(message.components)]
    .filter((part) => part.length > 0)
    .join('\n');
  const extras = [
    ...[...message.attachments.values()].map(({ name, url }) => `[file] ${name}: ${url}`),
    ...message.embeds.flatMap(({ title, description }) => {
      const shown = [title, description].filter(Boolean).join(': ');
      return shown ? [`[embed] ${shown}`] : [];
    }),
    ...[...message.stickers.values()].map(({ name }) => `[sticker] ${name}`),
  ];
  const body = [text, ...extras].filter((part) => part.length > 0).join('\n');
  return `[${utc(message.createdTimestamp)}] ${author}: ${body.replaceAll('\n', '\n    ')}`;
}

export interface TranscriptHeaderFacts {
  ticket: Ticket;
  label: string;
  server: { id: string; name: string };
  /** Usernames the bot knows, by ID. */
  names: ReadonlyMap<string, string>;
}

/** The transcript's opening lines: the ticket, its people with their IDs, and its form answers. */
export function transcriptHeader({ ticket, label, server, names }: TranscriptHeaderFacts): string {
  const person = (id: string) => `${names.get(id) ?? 'unknown'} (${id})`;
  const lines = [
    `Ticket #${ticket.id} · ${label}`,
    `Server: ${server.name} (${server.id})`,
    `Opened by: ${person(ticket.openerId)} at ${utc(ticket.createdAt)}`,
  ];
  if (ticket.closedAt) {
    lines.push(
      `Closed by: ${ticket.closedBy ? person(ticket.closedBy) : 'the bot'} at ${utc(ticket.closedAt)}`,
    );
  }
  if (ticket.closeReason) lines.push(`Reason: ${ticket.closeReason}`);
  if (ticket.claimedBy) lines.push(`Claimed by: ${person(ticket.claimedBy)}`);
  for (const { question, answer } of ticketAnswers(ticket)) {
    lines.push(`Q: ${question}`, `A: ${(answer || '-').replaceAll('\n', '\n   ')}`);
  }
  lines.push('', '--- Messages ---');
  return lines.join('\n');
}

/**
 * Whether Discord answered with a refusal, which trying again won't change. A server error, rate
 * limit, timeout or dropped connection is no answer.
 */
export function discordRefused(error: unknown): boolean {
  return (
    (error instanceof DiscordAPIError || error instanceof HTTPError) &&
    error.status < 500 &&
    error.status !== 429
  );
}

/**
 * Reads the channel oldest first, `historyPageSize` messages a request, until its end or the
 * message or byte bound. A page Discord refuses after the first ends the transcript early; the
 * first one refused throws, since there is nothing to show, and so does any page Discord didn't
 * answer, so the read can be tried again.
 */
export async function collectTranscript(
  channel: TranscriptChannel,
  header: string,
  /** Only messages newer than this one; '0' for all of them. */
  from = '0',
): Promise<Transcript> {
  const lines = [header];
  let bytes = Buffer.byteLength(header);
  let messages = 0;
  let after = from;
  let lastId: string | undefined;
  let stopped: string | undefined;
  reading: for (;;) {
    let page: TranscriptMessage[];
    try {
      const fetched = await channel.messages.fetch({
        limit: ticketLimits.historyPageSize,
        after,
        cache: false,
      });
      page = [...fetched.values()].sort(byId);
    } catch (error) {
      if (messages === 0 || !discordRefused(error)) throw error;
      stopped = 'I could not read the rest';
      break;
    }
    for (const message of page) {
      const line = transcriptEntry(message);
      const size = Buffer.byteLength(line) + 1;
      if (
        messages >= ticketLimits.transcriptMaxMessages ||
        bytes + size > ticketLimits.transcriptMaxBytes
      ) {
        stopped = 'the ticket was too long';
        break reading;
      }
      lines.push(line);
      bytes += size;
      messages += 1;
      lastId = message.id;
    }
    const last = page.at(-1);
    if (!last || page.length < ticketLimits.historyPageSize) break;
    after = last.id;
  }
  if (stopped) lines.push('', `--- The transcript stops here: ${stopped}. ---`);
  const truncated = stopped !== undefined;
  return { text: lines.join('\n'), messages, truncated, ...(lastId ? { lastId } : {}) };
}
