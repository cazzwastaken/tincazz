import { container } from '@sapphire/framework';
import {
  Collection,
  MessageFlags,
  type ModalBuilder,
  PermissionsBitField,
  RESTJSONErrorCodes,
} from 'discord.js';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import type { Db } from '../src/db/index.js';
import {
  closeTicket,
  encodeTicketId,
  getTicket,
  openTicket,
  startTickets,
  type Ticket,
  ticketAlreadyClosed,
  ticketAutoCloseJob,
  ticketClosing,
  ticketLimits,
  ticketPanels,
  ticketReasonInputId,
} from '../src/features/tickets/index.js';
import {
  beginTicketClose,
  closeTicketsInChannel,
  setTicketTranscripts,
  type TicketCategory,
  type TicketPanel,
  ticketInChannel,
} from '../src/features/tickets/store.js';
import { collectTranscript, transcriptEntry } from '../src/features/tickets/transcript.js';
import { cardButtons, cardText } from './support/card.js';
import { testDatabase } from './support/db.js';
import { testEnv } from './support/env.js';
import {
  discordError,
  fileText,
  ids,
  interact,
  memberBits,
  privateText,
  resetTickets,
  type StubMessage,
  say,
  seedPanel,
  snowflake,
  stubMessage,
  type TicketWorld,
  ticketButton,
  ticketModal,
  ticketWorld,
} from './support/tickets.js';

let client: ReturnType<typeof createClient>;
let db: Db;
let world: TicketWorld;
const openedAt = Date.UTC(2026, 0, 2);
const closedAt = Date.UTC(2026, 0, 3, 12, 30);
/** When `say` and `stubMessage` date a message, as a transcript line shows it. */
const said = '[2026-01-02 03:04:05 UTC]';
const opener = { id: ids.opener, username: 'Opener Person', bot: false };
const crashLog = 'https://cdn.discordapp.com/attachments/1/2/crash.log';

beforeAll(async () => {
  client = createClient(testEnv);
  await client.stores.load();
});

beforeEach(() => {
  db = testDatabase();
  resetTickets(db);
  world = ticketWorld(client);
});

afterEach(() => {
  vi.useRealTimers();
  ticketPanels.reset();
});

/** Opens a ticket of the panel's one type as the opener; its row as stored. */
async function openFrom(
  target: { panel: TicketPanel; category: TicketCategory },
  at = openedAt,
): Promise<Ticket> {
  const result = await openTicket(
    db,
    {
      guild: world.asGuild,
      user: { id: ids.opener, username: 'Opener Person' },
      panelId: target.panel.id,
      categoryId: target.category.id,
      creationId: snowflake(),
      answers: [],
      permissions: new PermissionsBitField(memberBits),
    },
    at,
  );
  if (!result.ok) throw new Error(result.reason);
  const ticket = ticketInChannel(db, result.channelId);
  if (!ticket) throw new Error('the ticket was not stored');
  return ticket;
}

async function threadTicket() {
  const ticket = await openFrom(seedPanel(db));
  const thread = world.opened.find(({ id }) => id === ticket.channelId);
  if (!thread) throw new Error('no thread opened');
  return { ticket, thread };
}

async function channelTicket() {
  const ticket = await openFrom(seedPanel(db, { category: { mode: 'channel' } }));
  const channel = world.created.find(({ id }) => id === ticket.channelId);
  if (!channel) throw new Error('no channel created');
  return { ticket, channel };
}

const close = (ticket: Pick<Ticket, 'id'>, closedBy: string | null = ids.staff) =>
  closeTicket(db, world.asGuild, ticket, { closedBy, reason: 'Fixed in 1.2' }, closedAt);

const transcriptsOn = () => setTicketTranscripts(db, ids.guild, ids.transcripts, 1);

/** The transcript posted in the transcript channel. */
const postedTranscript = () => world.transcripts.send.mock.calls[0]?.[0];

/** Discord's `after` paging over a history in creation order (newest first in each page). */
function pagesOf(history: readonly StubMessage[]) {
  return async ({ limit, after }: { limit: number; after: string }) => {
    const start = after === '0' ? 0 : history.findIndex(({ id }) => id === after) + 1;
    const page = history.slice(start, start + limit).reverse();
    return new Collection(page.map((message) => [message.id, message]));
  };
}

describe('a transcript line', () => {
  it('gives the time, the author with their ID, the text, then files, embeds and stickers', () => {
    const message = stubMessage(opener, 'It crashed\nagain', {
      createdTimestamp: Date.UTC(2026, 0, 2, 9, 8, 7),
      attachments: new Collection([
        ['1', { name: 'crash.log', url: crashLog }],
        ['2', { name: 'screen.png', url: 'https://cdn.discordapp.com/attachments/1/3/screen.png' }],
      ]),
      embeds: [
        { title: 'Build 42', description: 'Failed' },
        { title: null, description: null },
      ],
      stickers: new Collection([['5', { name: 'wave' }]]),
    });
    expect(transcriptEntry(message)).toBe(
      [
        `[2026-01-02 09:08:07 UTC] Opener Person (${ids.opener}): It crashed`,
        '    again',
        `    [file] crash.log: ${crashLog}`,
        '    [file] screen.png: https://cdn.discordapp.com/attachments/1/3/screen.png',
        '    [embed] Build 42: Failed',
        '    [sticker] wave',
      ].join('\n'),
    );
  });

  it('marks a bot, and shows a message that is only a file', () => {
    const message = stubMessage({ id: ids.staffBot, username: 'helperbot', bot: true }, '', {
      attachments: new Collection([['1', { name: 'crash.log', url: crashLog }]]),
    });
    expect(transcriptEntry(message)).toBe(
      `${said} helperbot [bot] (${ids.staffBot}): [file] crash.log: ${crashLog}`,
    );
  });
});

describe("reading a ticket's history", () => {
  it('reads a page at a time, oldest first, until a page comes back short', async () => {
    transcriptsOn();
    const { ticket, thread } = await threadTicket();
    const page = ticketLimits.historyPageSize;
    // With the first message: two full pages and half a page.
    const count = 2 * page + page / 2 - 1;
    for (let n = 1; n <= count; n++) say(world, thread, n % 2 ? ids.opener : ids.staff, `#${n}`);

    await close(ticket);

    expect(thread.messages.fetch.mock.calls.map(([query]) => query)).toEqual([
      { limit: page, after: '0', cache: false },
      { limit: page, after: thread.history[page - 1]?.id, cache: false },
      { limit: page, after: thread.history[2 * page - 1]?.id, cache: false },
    ]);
    const text = fileText(postedTranscript()) ?? '';
    const order = [...text.matchAll(/\): #(\d+)$/gmu)].map(([, n]) => Number(n));
    expect(order).toEqual(Array.from({ length: count }, (_, index) => index + 1));
    expect(cardText(postedTranscript())).toContain(`${count + 1} messages`);
  });

  it('stops at the message bound, says so, and reads no further', async () => {
    transcriptsOn();
    const { ticket, thread } = await threadTicket();
    const max = ticketLimits.transcriptMaxMessages;
    const page = ticketLimits.historyPageSize;
    // Two pages more than the bound, the first message included.
    for (let n = 1; n < max + 2 * page; n++) say(world, thread, ids.opener, `m${n}`);
    thread.messages.fetch.mockImplementation(pagesOf(thread.history));

    await close(ticket);

    // The page holding the first message past the bound is the last one read.
    expect(thread.messages.fetch).toHaveBeenCalledTimes(Math.floor(max / page) + 1);
    const lines = (fileText(postedTranscript()) ?? '').split('\n');
    // The first message and m1 to m(max - 1): `max` messages.
    expect(lines).toContain(`${said} Opener Person (${ids.opener}): m${max - 1}`);
    expect(lines).not.toContain(`${said} Opener Person (${ids.opener}): m${max}`);
    expect(lines.slice(-2)).toEqual([
      '',
      '--- The transcript stops here: the ticket was too long. ---',
    ]);
    expect(cardText(postedTranscript())).toContain(`${max} messages (the transcript stops early)`);
  });

  it('stops at the size bound', async () => {
    const big = 'x'.repeat(Math.floor(ticketLimits.transcriptMaxBytes * 0.4));
    const history = [1, 2, 3].map(() => stubMessage(opener, big));

    const transcript = await collectTranscript({ messages: { fetch: pagesOf(history) } }, 'Head');

    expect(transcript).toMatchObject({ messages: 2, truncated: true });
    expect(
      transcript.text.endsWith('--- The transcript stops here: the ticket was too long. ---'),
    ).toBe(true);
    expect(Buffer.byteLength(transcript.text)).toBeLessThan(ticketLimits.transcriptMaxBytes + 100);
  });

  it('ends early when a later page fails, and has nothing to show when the first does', async () => {
    const page = ticketLimits.historyPageSize;
    const history = Array.from({ length: page + page / 2 }, (_, n) => stubMessage(opener, `m${n}`));
    const pages = pagesOf(history);
    /** Discord's paging, failing from the `failing`th request on. */
    const flaky = (failing: number) => {
      let requests = 0;
      return async (query: { limit: number; after: string }) => {
        requests += 1;
        if (requests >= failing) throw discordError(RESTJSONErrorCodes.MissingAccess);
        return pages(query);
      };
    };

    const partial = await collectTranscript({ messages: { fetch: flaky(2) } }, 'Head');
    expect(partial).toMatchObject({ messages: page, truncated: true });
    expect(
      partial.text.endsWith('--- The transcript stops here: I could not read the rest. ---'),
    ).toBe(true);

    await expect(
      collectTranscript({ messages: { fetch: flaky(1) } }, 'Head'),
    ).rejects.toMatchObject({ code: RESTJSONErrorCodes.MissingAccess });
  });
});

describe('closing a thread ticket', () => {
  it('posts the transcript, DMs it to the opener, then locks and archives the thread', async () => {
    transcriptsOn();
    const { ticket, thread } = await threadTicket();
    say(world, thread, ids.opener, 'My game crashed', {
      createdTimestamp: Date.UTC(2026, 0, 2, 10),
      attachments: new Collection([['1', { name: 'crash.log', url: crashLog }]]),
    });
    say(world, thread, ids.staff, 'Fixed it', { createdTimestamp: Date.UTC(2026, 0, 2, 10, 5) });

    expect(await close(ticket)).toEqual({
      ok: true,
      text: `Closed ticket #1. Its transcript is in <#${ids.transcripts}>.`,
    });

    expect(world.transcripts.send).toHaveBeenCalledOnce();
    const posted = postedTranscript();
    expect(posted?.allowedMentions).toEqual({ parse: [] });
    expect(posted?.files?.map(({ name }) => name)).toEqual(['ticket-1.txt']);
    const summary = cardText(posted);
    expect(summary).toContain('### 🎫 Ticket #1 · General help');
    expect(summary).toContain(`🔒 Closed by <@${ids.staff}>`);
    expect(summary).toContain('Reason: Fixed in 1.2');
    expect(summary).toContain('3 messages');
    const text = fileText(posted) ?? '';
    expect(text.split('\n').slice(0, 7)).toEqual([
      'Ticket #1 · General help',
      `Server: Ticket Test Server (${ids.guild})`,
      `Opened by: Opener Person (${ids.opener}) at 2026-01-02 00:00:00 UTC`,
      `Closed by: staffer (${ids.staff}) at 2026-01-03 12:30:00 UTC`,
      'Reason: Fixed in 1.2',
      '',
      '--- Messages ---',
    ]);
    // The ticket's own first message, as its card reads, then the conversation.
    expect(text).toContain(`Tincazz [bot] (${ids.bot}): ## 🎫 Ticket #1 · General help`);
    expect(text.split('\n').slice(-3)).toEqual([
      `[2026-01-02 10:00:00 UTC] Opener Person (${ids.opener}): My game crashed`,
      `    [file] crash.log: ${crashLog}`,
      `[2026-01-02 10:05:00 UTC] staffer (${ids.staff}): Fixed it`,
    ]);

    const dms = world.dms.get(ids.opener) ?? [];
    expect(dms).toHaveLength(1);
    expect(cardText(dms[0])).toContain('### Your ticket in Ticket Test Server was closed');
    expect(cardText(dms[0])).toContain('Reason: Fixed in 1.2');
    expect(fileText(dms[0])).toBe(text);

    // Its first message shows the close and loses its buttons; a note, then locked and archived.
    expect(thread.edits.map(({ messageId }) => messageId)).toEqual([ticket.headerMessageId]);
    const header = thread.edits[0]?.payload;
    expect(cardText(header)).toContain(`🔒 Closed by <@${ids.staff}>`);
    expect(cardButtons(header)).toEqual([]);
    const note = thread.send.mock.calls.at(-1)?.[0];
    expect(cardText(note)).toContain('The ticket is locked and archived.');
    expect(note?.allowedMentions).toEqual({ parse: [] });
    expect(thread.edit).toHaveBeenCalledWith({
      locked: true,
      archived: true,
      reason: 'Ticket #1 closed',
    });
    expect(thread).toMatchObject({ locked: true, archived: true });
    expect(thread.delete).not.toHaveBeenCalled();

    expect(getTicket(db, ids.guild, ticket.id)).toMatchObject({
      status: 'closed',
      closedBy: ids.staff,
      closeReason: 'Fixed in 1.2',
      closedAt,
    });
    expect(container.ticketActivity?.has(thread.id)).toBe(false);
  });

  it('keeps the transcript out of a transcript channel everyone can read', async () => {
    transcriptsOn();
    world.transcripts.view.everyone = memberBits;
    const { ticket, thread } = await threadTicket();

    expect(await close(ticket)).toEqual({
      ok: true,
      text: `Closed ticket #1. I couldn't post its transcript in <#${ids.transcripts}>.`,
    });

    expect(world.transcripts.send).not.toHaveBeenCalled();
    // The opener still gets it, and a thread is locked all the same.
    expect(fileText(world.dms.get(ids.opener)?.[0])).toContain('--- Messages ---');
    expect(thread).toMatchObject({ locked: true, archived: true });
  });

  it('still closes when the opener takes no DMs', async () => {
    transcriptsOn();
    world.closedDms.add(ids.opener);
    const { ticket, thread } = await threadTicket();

    expect(await close(ticket)).toEqual({
      ok: true,
      text: `Closed ticket #1. Its transcript is in <#${ids.transcripts}>. I couldn't DM the member.`,
    });
    expect(world.dms.has(ids.opener)).toBe(false);
    expect(thread).toMatchObject({ locked: true, archived: true });
  });

  it('gives up on a DM that never answers', async () => {
    const { ticket, thread } = await threadTicket();
    world.guild.client.users.fetch.mockReturnValueOnce(new Promise<never>(() => undefined));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    const closing = close(ticket);
    await vi.advanceTimersByTimeAsync(ticketLimits.dmTimeoutMs);

    expect(await closing).toEqual({
      ok: true,
      text: "Closed ticket #1. I couldn't DM the member.",
    });
    expect(thread.locked).toBe(true);
  });

  it('reopens an archived thread so its first message shows the close', async () => {
    const { ticket, thread } = await threadTicket();
    // A quiet ticket archives itself, and Discord refuses edits in an archived thread.
    thread.archived = true;

    await close(ticket);

    expect(thread.setArchived).toHaveBeenCalledWith(false, 'Ticket #1 closing');
    expect(thread.edits.map(({ messageId }) => messageId)).toEqual([ticket.headerMessageId]);
    expect(cardButtons(thread.edits[0]?.payload)).toEqual([]);
    expect(thread).toMatchObject({ locked: true, archived: true });
  });
});

describe('closing a channel ticket', () => {
  it('deletes the channel once the opener has the transcript, when transcripts are off', async () => {
    const { ticket, channel } = await channelTicket();
    say(world, channel, ids.opener, 'Hello?');

    expect(await close(ticket)).toEqual({ ok: true, text: 'Closed ticket #1.' });

    expect(fileText(world.dms.get(ids.opener)?.[0])).toContain(
      `${said} Opener Person (${ids.opener}): Hello?`,
    );
    expect(channel.delete).toHaveBeenCalledWith('Ticket #1 closed');
    expect(world.channels.has(channel.id)).toBe(false);
  });

  it('deletes the channel after its transcript is posted', async () => {
    transcriptsOn();
    const { ticket, channel } = await channelTicket();

    expect(await close(ticket)).toEqual({
      ok: true,
      text: `Closed ticket #1. Its transcript is in <#${ids.transcripts}>.`,
    });
    const [posting] = world.transcripts.send.mock.invocationCallOrder;
    const [deleting] = channel.delete.mock.invocationCallOrder;
    expect(posting).toBeLessThan(deleting ?? 0);
  });

  it.each([
    [
      'Discord refuses the transcript',
      () =>
        world.transcripts.send.mockRejectedValueOnce(
          discordError(RESTJSONErrorCodes.MissingAccess),
        ),
    ],
    [
      'the transcript channel became public',
      () => {
        world.transcripts.view.everyone = memberBits;
      },
    ],
  ])('keeps the channel when %s', async (_case, fail) => {
    transcriptsOn();
    const { ticket, channel } = await channelTicket();
    fail();

    expect(await close(ticket)).toEqual({
      ok: true,
      text: `Closed ticket #1. I couldn't post its transcript in <#${ids.transcripts}>. I kept its channel so nothing is lost: delete it once you no longer need it.`,
    });

    expect(channel.delete).not.toHaveBeenCalled();
    // Its first message shows the close without buttons, and a note says why it stays.
    expect(channel.messages.edit).toHaveBeenCalledOnce();
    const [messageId, header] = channel.messages.edit.mock.calls[0] ?? [];
    expect(messageId).toBe(ticket.headerMessageId);
    expect(cardText(header)).toContain(`🔒 Closed by <@${ids.staff}>`);
    expect(cardButtons(header)).toEqual([]);
    expect(cardText(channel.send.mock.calls.at(-1)?.[0])).toContain(
      "I couldn't save its transcript, so this channel stays",
    );
    expect(getTicket(db, ids.guild, ticket.id)?.status).toBe('closed');
  });

  it('keeps the channel when its history cannot be read', async () => {
    transcriptsOn();
    const { ticket, channel } = await channelTicket();
    channel.messages.fetch.mockRejectedValueOnce(discordError(RESTJSONErrorCodes.MissingAccess));

    expect(await close(ticket)).toEqual({
      ok: true,
      text: `Closed ticket #1. I couldn't post its transcript in <#${ids.transcripts}>. I kept its channel so nothing is lost: delete it once you no longer need it.`,
    });
    expect(world.transcripts.send).not.toHaveBeenCalled();
    expect(channel.delete).not.toHaveBeenCalled();
    // The opener is still told, without a file.
    const dm = world.dms.get(ids.opener)?.[0];
    expect(cardText(dm)).toContain('### Your ticket in Ticket Test Server was closed');
    expect(dm?.files ?? []).toEqual([]);
  });
});

describe('closing twice', () => {
  it('lets only the first of two closes through', async () => {
    transcriptsOn();
    const { ticket, thread } = await threadTicket();

    const [first, second] = await Promise.all([
      close(ticket, ids.staff),
      closeTicket(
        db,
        world.asGuild,
        ticket,
        { closedBy: ids.opener, reason: 'Never mind' },
        closedAt + 1,
      ),
    ]);

    expect(first.ok).toBe(true);
    expect(second).toEqual({ ok: false, reason: ticketClosing });
    expect(getTicket(db, ids.guild, ticket.id)).toMatchObject({
      status: 'closed',
      closedBy: ids.staff,
      closeReason: 'Fixed in 1.2',
      closedAt,
    });
    expect(world.transcripts.send).toHaveBeenCalledOnce();
    expect(world.dms.get(ids.opener)).toHaveLength(1);
    expect(thread.edit).toHaveBeenCalledOnce();
  });

  it('answers a later Close or close form privately, changing nothing', async () => {
    const { ticket, thread } = await threadTicket();
    const ref = { guildId: ids.guild, ticketId: ticket.id };
    await close(ticket, ids.opener);
    const sent = thread.send.mock.calls.length;
    const staff = { userId: ids.staff, roles: [ids.staffRole], channelId: thread.id };

    // A staff member opened the close form before the ticket closed, and submits it now.
    const form = await interact(
      client,
      ticketModal(
        client,
        world,
        encodeTicketId({ kind: 'reason', ...ref }),
        { [ticketReasonInputId]: 'Late' },
        staff,
      ),
    );
    expect(privateText(form)).toBe(ticketAlreadyClosed);
    expect(form.deferReply).not.toHaveBeenCalled();

    const press = await interact(
      client,
      ticketButton(client, world, encodeTicketId({ kind: 'close', ...ref }), staff),
    );
    expect(privateText(press)).toBe(ticketAlreadyClosed);
    expect(press.showModal).not.toHaveBeenCalled();

    expect(getTicket(db, ids.guild, ticket.id)).toMatchObject({
      closedBy: ids.opener,
      closeReason: 'Fixed in 1.2',
    });
    expect(world.dms.get(ids.opener)).toHaveLength(1);
    expect(thread.send).toHaveBeenCalledTimes(sent);
  });
});

describe('the Close button', () => {
  it('asks for a reason, and the form closes the ticket with it', async () => {
    const { ticket, thread } = await threadTicket();
    const ref = { guildId: ids.guild, ticketId: ticket.id };
    const who = { userId: ids.opener, channelId: thread.id };

    const press = await interact(
      client,
      ticketButton(client, world, encodeTicketId({ kind: 'close', ...ref }), who),
    );
    const form = (press.showModal.mock.calls as unknown as [[ModalBuilder]])[0][0].toJSON();
    const formId = encodeTicketId({ kind: 'reason', ...ref });
    expect(form.custom_id).toBe(formId);
    expect(getTicket(db, ids.guild, ticket.id)?.status).toBe('open');

    const submit = await interact(
      client,
      ticketModal(client, world, formId, { [ticketReasonInputId]: 'All sorted, thanks' }, who),
    );
    expect(submit.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
    expect(cardText(submit.editReply.mock.calls[0]?.[0])).toBe('Closed ticket #1.');
    expect(getTicket(db, ids.guild, ticket.id)).toMatchObject({
      status: 'closed',
      closedBy: ids.opener,
      closeReason: 'All sorted, thanks',
    });
    expect(thread.locked).toBe(true);
  });

  it('closes with no reason when the form is sent empty', async () => {
    const { ticket, thread } = await threadTicket();
    const formId = encodeTicketId({ kind: 'reason', guildId: ids.guild, ticketId: ticket.id });

    // Discord leaves an unfilled optional field out of the submission.
    const submit = await interact(
      client,
      ticketModal(
        client,
        world,
        formId,
        {},
        {
          userId: ids.staff,
          roles: [ids.staffRole],
          channelId: thread.id,
        },
      ),
    );

    expect(cardText(submit.editReply.mock.calls[0]?.[0])).toBe('Closed ticket #1.');
    expect(getTicket(db, ids.guild, ticket.id)).toMatchObject({
      status: 'closed',
      closedBy: ids.staff,
      closeReason: null,
    });
    expect(cardText(world.dms.get(ids.opener)?.[0])).not.toContain('Reason:');
  });
});

/** Discord not answering: no refusal, just a dropped request. */
const dropped = () => new Error('socket hang up');

/** The hourly job's run, by a client in the ticket server. */
const nextRun = () =>
  ticketAutoCloseJob.run(
    { guilds: { cache: new Collection([[ids.guild, world.guild]]) } } as never,
    closedAt + 3_600_000,
  );

const statusOf = (ticket: Pick<Ticket, 'id'>) => getTicket(db, ids.guild, ticket.id)?.status;

const stillClosing = {
  ok: true,
  text: "Ticket #1 is closing, but Discord didn't answer: I'll finish it within the hour.",
};

describe('a close Discord interrupts', () => {
  it.each([
    ['the channel fetch drops', () => world.guild.channels.fetch.mockRejectedValueOnce(dropped())],
    [
      'the channel fetch meets a server error',
      () =>
        world.guild.channels.fetch.mockRejectedValueOnce(
          discordError(RESTJSONErrorCodes.GeneralError, 503),
        ),
    ],
  ])('stays closing when %s, and the next run finishes it', async (_case, fail) => {
    transcriptsOn();
    const { ticket, channel } = await channelTicket();
    fail();

    expect(await close(ticket)).toEqual(stillClosing);
    expect(statusOf(ticket)).toBe('closing');
    expect(channel.delete).not.toHaveBeenCalled();
    expect(world.dms.size).toBe(0);

    await nextRun();

    expect(statusOf(ticket)).toBe('closed');
    expect(getTicket(db, ids.guild, ticket.id)).toMatchObject({
      closedBy: ids.staff,
      closeReason: 'Fixed in 1.2',
      closedAt,
    });
    expect(world.transcripts.send).toHaveBeenCalledOnce();
    expect(world.dms.get(ids.opener)).toHaveLength(1);
    expect(channel.delete).toHaveBeenCalledOnce();
  });

  it('waits for a history page that dropped instead of saving a cut transcript', async () => {
    transcriptsOn();
    const { ticket, channel } = await channelTicket();
    channel.messages.fetch.mockRejectedValueOnce(dropped());

    expect(await close(ticket)).toEqual(stillClosing);
    expect(world.transcripts.send).not.toHaveBeenCalled();
    expect(channel.delete).not.toHaveBeenCalled();

    await nextRun();

    expect(fileText(postedTranscript())).not.toContain('The transcript stops here');
    expect(statusOf(ticket)).toBe('closed');
    expect(channel.delete).toHaveBeenCalledOnce();
  });

  it('neither posts the transcript nor DMs again when only the delete has to be retried', async () => {
    transcriptsOn();
    const { ticket, channel } = await channelTicket();
    channel.delete.mockRejectedValueOnce(dropped());

    expect(await close(ticket)).toEqual(stillClosing);
    await nextRun();

    expect(statusOf(ticket)).toBe('closed');
    expect(world.transcripts.send).toHaveBeenCalledOnce();
    expect(world.dms.get(ids.opener)).toHaveLength(1);
    expect(channel.delete).toHaveBeenCalledTimes(2);
  });

  it('saves what was written since the transcript before retrying the delete', async () => {
    transcriptsOn();
    const { ticket, channel } = await channelTicket();
    say(world, channel, ids.opener, 'Before');
    channel.delete.mockRejectedValueOnce(dropped());
    await close(ticket);
    say(world, channel, ids.staff, 'After');

    // The check itself dropping leaves the channel for another run.
    channel.messages.fetch.mockRejectedValueOnce(dropped());
    await nextRun();
    expect(statusOf(ticket)).toBe('closing');
    expect(channel.delete).toHaveBeenCalledOnce();

    await nextRun();

    expect(statusOf(ticket)).toBe('closed');
    expect(world.transcripts.send).toHaveBeenCalledTimes(2);
    const more = fileText(world.transcripts.send.mock.calls[1]?.[0]);
    expect(more).toContain('After');
    expect(more).not.toContain('Before');
    expect(world.dms.get(ids.opener)).toHaveLength(1);
    expect(channel.delete).toHaveBeenCalledTimes(2);
  });

  it('keeps the channel when what was written since cannot be posted', async () => {
    transcriptsOn();
    const { ticket, channel } = await channelTicket();
    channel.delete.mockRejectedValueOnce(dropped());
    await close(ticket);
    say(world, channel, ids.staff, 'After');
    world.transcripts.view.everyone = memberBits;

    await nextRun();

    expect(statusOf(ticket)).toBe('closed');
    expect(channel.delete).toHaveBeenCalledOnce();
    expect(cardText(channel.send.mock.calls.at(-1)?.[0])).toContain('this channel stays');
  });

  it('DMs what was written since when there is no transcript channel', async () => {
    const { ticket, channel } = await channelTicket();
    channel.delete.mockRejectedValueOnce(dropped());
    await close(ticket);
    say(world, channel, ids.staff, 'After');

    await nextRun();

    const dms = world.dms.get(ids.opener) ?? [];
    expect(dms).toHaveLength(2);
    expect(fileText(dms[1])).toContain('After');
    expect(channel.delete).toHaveBeenCalledTimes(2);
  });

  it('clears the controls of a thread staff had locked and archived by hand', async () => {
    const { ticket, thread } = await threadTicket();
    thread.locked = true;
    thread.archived = true;

    await close(ticket);

    expect(cardButtons(thread.edits[0]?.payload)).toEqual([]);
    expect(thread).toMatchObject({ locked: true, archived: true });
    expect(statusOf(ticket)).toBe('closed');
  });

  it('posts its closing note once when only the lock has to be retried', async () => {
    const { ticket, thread } = await threadTicket();
    thread.edit.mockRejectedValueOnce(dropped());
    const sent = thread.send.mock.calls.length;

    await close(ticket);
    expect(statusOf(ticket)).toBe('closing');
    await nextRun();

    expect(statusOf(ticket)).toBe('closed');
    expect(thread).toMatchObject({ locked: true, archived: true });
    expect(thread.send).toHaveBeenCalledTimes(sent + 1);
  });

  it('is finished at startup after a restart', async () => {
    transcriptsOn();
    const { ticket, channel } = await channelTicket();
    // As a process that stopped right after deciding the close left it.
    beginTicketClose(db, ids.guild, ticket.id, { closedBy: ids.staff, reason: 'Done' }, closedAt);
    client.guilds.cache.set(ids.guild, world.guild as never);
    try {
      await startTickets(db);
    } finally {
      client.guilds.cache.delete(ids.guild);
    }

    expect(statusOf(ticket)).toBe('closed');
    expect(fileText(postedTranscript())).toContain('Reason: Done');
    expect(world.dms.get(ids.opener)).toHaveLength(1);
    expect(channel.delete).toHaveBeenCalledOnce();
  });

  it.each([
    ['Unknown Channel', RESTJSONErrorCodes.UnknownChannel],
    ['Missing Access', RESTJSONErrorCodes.MissingAccess],
  ])('closes without a transcript on %s', async (_case, code) => {
    transcriptsOn();
    const { ticket, channel } = await channelTicket();
    world.guild.channels.fetch.mockRejectedValueOnce(discordError(code));

    expect(await close(ticket)).toMatchObject({ ok: true });

    expect(statusOf(ticket)).toBe('closed');
    expect(channel.delete).not.toHaveBeenCalled();
    expect(world.transcripts.send).not.toHaveBeenCalled();
    expect(world.dms.get(ids.opener)).toHaveLength(1);
  });

  it('keeps who closed it when the channel is deleted before it is finished', async () => {
    const { ticket, channel } = await channelTicket();
    channel.delete.mockRejectedValueOnce(dropped());
    await close(ticket);

    expect(closeTicketsInChannel(db, channel.id, 'Deleted', closedAt + 1)).toEqual([]);
    world.channels.delete(channel.id);
    await nextRun();

    expect(getTicket(db, ids.guild, ticket.id)).toMatchObject({
      status: 'closed',
      closedBy: ids.staff,
      closeReason: 'Fixed in 1.2',
    });
    expect(world.dms.get(ids.opener)).toHaveLength(1);
  });

  it('runs one close at a time, and says so to a second press', async () => {
    transcriptsOn();
    const { ticket, thread } = await threadTicket();

    const first = close(ticket);
    const [second] = await Promise.all([close(ticket, ids.opener), nextRun()]);

    expect(second).toEqual({ ok: false, reason: ticketClosing });
    expect((await first).ok).toBe(true);
    expect(world.transcripts.send).toHaveBeenCalledOnce();
    expect(world.dms.get(ids.opener)).toHaveLength(1);
    expect(thread.edit).toHaveBeenCalledOnce();
  });

  it('answers the Close button of a closing ticket privately', async () => {
    const { ticket, thread } = await threadTicket();
    thread.edit.mockRejectedValueOnce(dropped());
    await close(ticket);

    const press = await interact(
      client,
      ticketButton(
        client,
        world,
        encodeTicketId({ kind: 'close', guildId: ids.guild, ticketId: ticket.id }),
        { userId: ids.opener, channelId: thread.id },
      ),
    );

    expect(privateText(press)).toBe(ticketClosing);
    expect(press.showModal).not.toHaveBeenCalled();
  });

  it('does not count a closing ticket against its opener', async () => {
    const target = seedPanel(db, { category: { mode: 'channel' } });
    const ticket = await openFrom(target);
    world.created[0]?.delete.mockRejectedValueOnce(dropped());
    await close(ticket);
    expect(statusOf(ticket)).toBe('closing');

    expect((await openFrom(target, openedAt + ticketLimits.openCooldownMs)).id).toBe(ticket.id + 1);
  });
});
