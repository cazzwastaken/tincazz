import { container } from '@sapphire/framework';
import {
  ChannelType,
  Collection,
  Events,
  GatewayDispatchEvents,
  PermissionsBitField,
  RESTJSONErrorCodes,
} from 'discord.js';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import type { Db } from '../src/db/index.js';
import {
  closeTicket,
  getTicket,
  openTicket,
  startTickets,
  type Ticket,
  ticketAutoCloseJob,
  ticketLimits,
  ticketPanels,
} from '../src/features/tickets/index.js';
import {
  addTicketStaffRole,
  deleteTicketPanel,
  getTicketCategory,
  getTicketPanel,
  markTicketOpen,
  reserveTicket,
  setTicketAutoClose,
  setTicketChannel,
  setTicketHeader,
  setTicketMaxOpen,
  setTicketTranscripts,
  type TicketCategory,
  type TicketPanel,
  ticketInChannel,
  ticketStaffRoleIds,
  touchTicket,
  updateTicketPanel,
} from '../src/features/tickets/store.js';
import { cardText } from './support/card.js';
import { testDatabase } from './support/db.js';
import { testEnv } from './support/env.js';
import {
  configLog,
  discordError,
  fileText,
  ids,
  memberBits,
  resetTickets,
  seedPanel,
  snowflake,
  type TextStub,
  type TicketWorld,
  ticketWorld,
} from './support/tickets.js';

let client: ReturnType<typeof createClient>;
let db: Db;
let world: TicketWorld;
const hour = 3_600_000;
const elsewhere = '200000000000000002';
const deletedReason = 'Its thread or channel was deleted';

beforeAll(async () => {
  client = createClient(testEnv);
  await client.stores.load();
});

/** When the next `openFrom` happens: each one past the member's opening cooldown. */
let nextOpenAt = Date.UTC(2026, 0, 2);

beforeEach(() => {
  db = testDatabase();
  resetTickets(db);
  world = ticketWorld(client);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  ticketPanels.reset();
});

/** Opens a ticket of the panel's one type; its row as stored. */
async function openFrom(
  target: { panel: TicketPanel; category: TicketCategory },
  user: { id: string; username: string } = { id: ids.opener, username: 'Opener Person' },
): Promise<Ticket> {
  const result = await openTicket(
    db,
    {
      guild: world.asGuild,
      user,
      panelId: target.panel.id,
      categoryId: target.category.id,
      creationId: snowflake(),
      answers: [],
      permissions: new PermissionsBitField(memberBits),
    },
    nextOpenAt,
  );
  nextOpenAt += ticketLimits.openCooldownMs;
  if (!result.ok) throw new Error(result.reason);
  const ticket = ticketInChannel(db, result.channelId);
  if (!ticket) throw new Error('the ticket was not stored');
  return ticket;
}

const status = (ticket: Pick<Ticket, 'id'>, guildId: string = ids.guild) =>
  getTicket(db, guildId, ticket.id)?.status;

/** The auto-close job, run by a client in these servers. */
const autoClose = (now: number, ...guilds: { id: string }[]) =>
  ticketAutoCloseJob.run(
    { guilds: { cache: new Collection(guilds.map((guild) => [guild.id, guild])) } } as never,
    now,
  );

describe('auto-close', () => {
  it('removes the form answers of tickets closed thirty days ago', async () => {
    const ticket = await openFrom(seedPanel(db));
    const closedAt = Date.UTC(2026, 1, 1);
    await closeTicket(db, world.asGuild, ticket, { closedBy: ids.staff, reason: null }, closedAt);
    db.$client.prepare('update tickets set answers = ?').run('[{"question":"Q","answer":"A"}]');

    await autoClose(closedAt + ticketLimits.answersKeptMs, world.guild);

    expect(getTicket(db, ids.guild, ticket.id)?.answers).toBe('[]');
  });

  it('closes the open tickets quiet for the set time, with the reason and a transcript', async () => {
    setTicketTranscripts(db, ids.guild, ids.transcripts, 1);
    setTicketAutoClose(db, ids.guild, 24, 1);
    setTicketMaxOpen(db, ids.guild, 3, 1);
    const target = seedPanel(db);
    const quiet = await openFrom(target);
    const recent = await openFrom(target);
    const closed = await openFrom(target);
    const now = Date.UTC(2026, 1, 1);
    touchTicket(db, ids.guild, quiet.id, now - 24 * hour);
    touchTicket(db, ids.guild, recent.id, now - 24 * hour + 1);
    touchTicket(db, ids.guild, closed.id, now - 48 * hour);
    await closeTicket(
      db,
      world.asGuild,
      closed,
      { closedBy: ids.staff, reason: 'Solved' },
      now - 47 * hour,
    );

    expect(await autoClose(now, world.guild)).toBe(true);

    expect(getTicket(db, ids.guild, quiet.id)).toMatchObject({
      status: 'closed',
      closedBy: null,
      closeReason: 'No messages for 24 hours',
    });
    expect(status(recent)).toBe('open');
    expect(getTicket(db, ids.guild, closed.id)).toMatchObject({
      closedBy: ids.staff,
      closeReason: 'Solved',
      closedAt: now - 47 * hour,
    });
    // Closed as any close is: its transcript, and the opener told why.
    expect(world.transcripts.send).toHaveBeenCalledTimes(2);
    const transcript = fileText(world.transcripts.send.mock.calls[1]?.[0]) ?? '';
    expect(transcript).toMatch(/^Closed by: the bot at /mu);
    expect(transcript).toContain('Reason: No messages for 24 hours');
    expect(cardText(world.dms.get(ids.opener)?.at(-1))).toContain(
      'Reason: No messages for 24 hours',
    );
  });

  it('says "1 hour" for one', async () => {
    setTicketAutoClose(db, ids.guild, 1, 1);
    const ticket = await openFrom(seedPanel(db));
    const now = Date.UTC(2026, 1, 1);
    touchTicket(db, ids.guild, ticket.id, now - hour);

    await autoClose(now, world.guild);

    expect(getTicket(db, ids.guild, ticket.id)?.closeReason).toBe('No messages for 1 hour');
  });

  it('closes nothing while it is off', async () => {
    const ticket = await openFrom(seedPanel(db));
    touchTicket(db, ids.guild, ticket.id, 0);
    const later = Date.UTC(2027, 0, 1);

    // Never turned on, then turned on and off again.
    await autoClose(later, world.guild);
    setTicketAutoClose(db, ids.guild, 24, 1);
    setTicketAutoClose(db, ids.guild, undefined, 2);
    await autoClose(later, world.guild);

    expect(status(ticket)).toBe('open');
    expect(world.dms.size).toBe(0);
  });

  it('closes at most a batch a run, the quietest first, in the servers the bot is in', async () => {
    const target = seedPanel(db);
    setTicketAutoClose(db, ids.guild, 1, 1);
    setTicketAutoClose(db, elsewhere, 1, 1);
    /** An open ticket with no thread, last active at `at`. */
    const quietSince = (guildId: string, at: number) => {
      const reserved = reserveTicket(
        db,
        {
          guildId,
          categoryId: target.category.id,
          // Each their own, clear of the opening cooldown.
          openerId: snowflake(),
          mode: 'thread',
          creationId: snowflake(),
          answers: [],
        },
        100,
        at,
      );
      if (!('ticket' in reserved)) throw new Error('refused');
      markTicketOpen(db, guildId, reserved.ticket.id, snowflake(), at);
      return reserved.ticket;
    };
    // The quietest of all is in a server the bot left.
    const away = quietSince(elsewhere, 0);
    const batch = ticketLimits.autoCloseBatch;
    // Numbered in the opposite order of their quiet: the first opened was active last.
    const latest = quietSince(ids.guild, batch + 1);
    const quieter = Array.from({ length: batch }, (_, index) =>
      quietSince(ids.guild, batch - index),
    );

    await autoClose(2 * hour, world.guild);

    expect(quieter.map((ticket) => status(ticket))).toEqual(quieter.map(() => 'closed'));
    expect(status(latest)).toBe('open');
    expect(status(away, elsewhere)).toBe('open');

    // The next run takes the rest.
    await autoClose(2 * hour, world.guild);
    expect(status(latest)).toBe('closed');
  });

  it('leaves a ticket someone writes in while the ones before it close', async () => {
    setTicketMaxOpen(db, ids.guild, 5, 1);
    setTicketAutoClose(db, ids.guild, 1, 1);
    const target = seedPanel(db);
    const first = await openFrom(target);
    const second = await openFrom(target);
    const now = Date.UTC(2026, 5, 1);
    touchTicket(db, ids.guild, first.id, now - 3 * hour);
    touchTicket(db, ids.guild, second.id, now - 2 * hour);
    const thread = world.opened.find(({ id }) => id === first.channelId);
    thread?.messages.fetch.mockImplementationOnce(async () => {
      touchTicket(db, ids.guild, second.id, now - 1);
      return new Collection();
    });

    await autoClose(now, world.guild);

    expect(status(first)).toBe('closed');
    expect(status(second)).toBe('open');
  });
});

describe('activity', () => {
  /** A message as the gateway hands it to the listeners. */
  const post = (channelId: string, userId: string, bot = false) =>
    client.emit(Events.MessageCreate, {
      id: snowflake(),
      content: 'Any news?',
      createdTimestamp: Date.now(),
      author: { id: userId, bot },
      webhookId: null,
      system: false,
      guild: world.guild,
      guildId: ids.guild,
      channelId,
      channel: {
        id: channelId,
        type: ChannelType.PrivateThread,
        isDMBased: () => false,
        isThread: () => true,
        permissionsFor: () => ({ has: () => true }),
      },
      client,
      inGuild: () => true,
      reply: vi.fn(async () => ({ createdTimestamp: Date.now(), edit: vi.fn() })),
    } as never);

  const lastActivity = (ticket: Pick<Ticket, 'id'>) =>
    getTicket(db, ids.guild, ticket.id)?.lastActivityAt;

  it("writes a member's message as the ticket's last activity, at most once a minute", async () => {
    const ticket = await openFrom(seedPanel(db));
    const channelId = ticket.channelId ?? '';
    const start = Date.UTC(2026, 0, 5);
    vi.useFakeTimers({ toFake: ['Date'] });

    vi.setSystemTime(start);
    post(channelId, ids.opener);
    expect(lastActivity(ticket)).toBe(start);

    vi.setSystemTime(start + ticketLimits.activityWriteMs - 1);
    post(channelId, ids.staff);
    expect(lastActivity(ticket)).toBe(start);

    vi.setSystemTime(start + ticketLimits.activityWriteMs);
    post(channelId, ids.staff);
    expect(lastActivity(ticket)).toBe(start + ticketLimits.activityWriteMs);
    expect(container.logger.error).not.toHaveBeenCalled();
  });

  it('ignores bots, other channels and closed tickets', async () => {
    setTicketMaxOpen(db, ids.guild, 2, 1);
    const target = seedPanel(db);
    const open = await openFrom(target);
    const closed = await openFrom(target);
    await closeTicket(db, world.asGuild, closed, { closedBy: ids.staff, reason: null }, 5);
    touchTicket(db, ids.guild, open.id, 5);
    const closedActivity = lastActivity(closed);

    post(open.channelId ?? '', ids.staffBot, true);
    post(ids.otherChannel, ids.opener);
    post(closed.channelId ?? '', ids.opener);

    expect(lastActivity(open)).toBe(5);
    expect(lastActivity(closed)).toBe(closedActivity);
    // The listener still counts the open one.
    post(open.channelId ?? '', ids.opener);
    expect(lastActivity(open)).not.toBe(5);
    expect(container.logger.error).not.toHaveBeenCalled();
  });

  it('tracks the open tickets again at startup, dropping opens a restart cut off', async () => {
    const target = seedPanel(db);
    const ticket = await openFrom(target);
    const cutOff = reserveTicket(
      db,
      {
        guildId: ids.guild,
        categoryId: target.category.id,
        openerId: ids.outsider,
        mode: 'thread',
        creationId: snowflake(),
        answers: [],
      },
      1,
      Date.now(),
    );
    if (!('ticket' in cutOff)) throw new Error('refused');
    // A restart forgets what it tracked.
    container.ticketActivity?.clear();
    touchTicket(db, ids.guild, ticket.id, 5);

    await startTickets(db);

    expect(getTicket(db, ids.guild, cutOff.ticket.id)).toBeUndefined();
    post(ticket.channelId ?? '', ids.opener);
    expect(lastActivity(ticket)).not.toBe(5);
  });
});

describe('opens a restart cut off', () => {
  /** A ticket still `opening`, whose thread exists, with or without its first message recorded. */
  async function cutOff(headerMessageId?: string) {
    const target = seedPanel(db);
    const reserved = reserveTicket(
      db,
      {
        guildId: ids.guild,
        categoryId: target.category.id,
        openerId: ids.opener,
        mode: 'thread',
        creationId: snowflake(),
        answers: [],
      },
      1,
      nextOpenAt,
    );
    if (!('ticket' in reserved)) throw new Error('refused');
    const { id } = reserved.ticket;
    const thread = world.thread(world.panelChannel, { name: 'ticket' });
    setTicketChannel(db, ids.guild, id, thread.id);
    if (headerMessageId) setTicketHeader(db, ids.guild, id, headerMessageId);
    return { ticket: { id }, thread };
  }

  async function restart() {
    client.guilds.cache.set(ids.guild, world.guild as never);
    try {
      await startTickets(db);
    } finally {
      client.guilds.cache.delete(ids.guild);
    }
  }

  it('completes one whose first message was posted, adding its people again', async () => {
    const { ticket, thread } = await cutOff('header-1');
    await restart();
    expect(getTicket(db, ids.guild, ticket.id)).toMatchObject({
      status: 'open',
      channelId: thread.id,
      headerMessageId: 'header-1',
    });
    expect(thread.members.add.mock.calls.map(([userId]) => userId)).toEqual([
      ids.opener,
      ids.staff,
    ]);
    expect(thread.delete).not.toHaveBeenCalled();
    expect(container.ticketActivity?.has(thread.id)).toBe(true);
  });

  it('deletes the thread of one with no first message, then gives its number back', async () => {
    const { ticket, thread } = await cutOff();
    await restart();
    expect(thread.delete).toHaveBeenCalledOnce();
    expect(getTicket(db, ids.guild, ticket.id)).toBeUndefined();
  });

  it('gives the number back when that thread is already gone', async () => {
    const { ticket, thread } = await cutOff();
    world.channels.delete(thread.id);
    await restart();
    expect(getTicket(db, ids.guild, ticket.id)).toBeUndefined();
  });

  it('keeps the number while the thread cannot be deleted, and tries again hourly', async () => {
    const { ticket, thread } = await cutOff();
    thread.delete.mockRejectedValueOnce(discordError(RESTJSONErrorCodes.MissingPermissions));
    await restart();
    expect(status(ticket)).toBe('opening');

    // An open may be under way until it is stale.
    const reservedAt = getTicket(db, ids.guild, ticket.id)?.createdAt ?? 0;
    await autoClose(reservedAt + ticketLimits.openingStaleMs - 1, world.guild);
    expect(thread.delete).toHaveBeenCalledOnce();
    await autoClose(reservedAt + ticketLimits.openingStaleMs, world.guild);
    expect(thread.delete).toHaveBeenCalledTimes(2);
    expect(getTicket(db, ids.guild, ticket.id)).toBeUndefined();
  });
});

describe('deletes', () => {
  /** What Discord still has: every channel of the world not deleted. */
  const discordHas = () =>
    vi.spyOn(client.channels, 'fetch').mockImplementation(async (id: string) => {
      const found = world.channels.get(id);
      if (!found) throw discordError(RESTJSONErrorCodes.UnknownChannel, 404);
      return found as never;
    });

  /** Deletes a text channel as Discord and discord.js do: its threads go with it, unannounced. */
  function deleteChannel(channel: TextStub) {
    for (const thread of world.opened.filter(({ parentId }) => parentId === channel.id)) {
      world.channels.delete(thread.id);
      client.channels.cache.delete(thread.id);
    }
    world.channels.delete(channel.id);
    client.channels.cache.delete(channel.id);
    client.emit(Events.ChannelDelete, {
      id: channel.id,
      type: ChannelType.GuildText,
      guildId: ids.guild,
      guild: { id: ids.guild },
      threads: { cache: new Collection() },
    } as never);
  }

  it('closes at startup the tickets whose thread or channel was deleted while offline', async () => {
    setTicketMaxOpen(db, ids.guild, 5, 1);
    const kept = await openFrom(seedPanel(db));
    const goneThread = await openFrom(seedPanel(db));
    const goneChannel = await openFrom(seedPanel(db, { category: { mode: 'channel' } }));
    const hidden = await openFrom(seedPanel(db));
    // Deleted with no event (the bot was offline), and gone from the cache after a restart.
    for (const ticket of [goneThread, goneChannel]) {
      world.channels.delete(ticket.channelId ?? '');
      client.channels.cache.delete(ticket.channelId ?? '');
    }
    // Archived (out of the cache) but still there, and one the bot merely can't read.
    client.channels.cache.delete(kept.channelId ?? '');
    client.channels.cache.delete(hidden.channelId ?? '');
    const fetch = discordHas();
    fetch.mockImplementation(async (id: string) => {
      if (id === hidden.channelId) throw discordError(RESTJSONErrorCodes.MissingAccess, 403);
      const found = world.channels.get(id);
      if (!found) throw discordError(RESTJSONErrorCodes.UnknownChannel, 404);
      return found as never;
    });
    client.guilds.cache.set(ids.guild, world.guild as never);
    try {
      await startTickets(db);
    } finally {
      client.guilds.cache.delete(ids.guild);
    }

    for (const ticket of [goneThread, goneChannel]) {
      expect(getTicket(db, ids.guild, ticket.id)).toMatchObject({
        status: 'closed',
        closedBy: null,
        closeReason: deletedReason,
      });
    }
    expect(status(kept)).toBe('open');
    expect(status(hidden)).toBe('open');
    expect(world.dms.size).toBe(0);
  });

  it('asks Discord nothing at startup about a server the bot is not in', async () => {
    const ticket = await openFrom(seedPanel(db));
    world.channels.delete(ticket.channelId ?? '');
    client.channels.cache.delete(ticket.channelId ?? '');
    const fetch = discordHas();

    await startTickets(db);

    expect(fetch).not.toHaveBeenCalled();
    expect(status(ticket)).toBe('open');
  });

  it('closes the ticket of a deleted thread, with no transcript', async () => {
    setTicketTranscripts(db, ids.guild, ids.transcripts, 1);
    const ticket = await openFrom(seedPanel(db));
    const thread = world.opened[0];

    client.emit(Events.Raw, {
      t: GatewayDispatchEvents.ThreadDelete,
      d: {
        id: ticket.channelId,
        guild_id: ids.guild,
        parent_id: ids.panelChannel,
        type: ChannelType.PrivateThread,
      },
    } as never);

    expect(getTicket(db, ids.guild, ticket.id)).toMatchObject({
      status: 'closed',
      closedBy: null,
      closeReason: deletedReason,
    });
    expect(container.ticketActivity?.has(ticket.channelId ?? '')).toBe(false);
    expect(thread?.messages.fetch).not.toHaveBeenCalled();
    expect(world.transcripts.send).not.toHaveBeenCalled();
    expect(world.dms.size).toBe(0);
  });

  it('closes the ticket of a deleted channel, with no transcript', async () => {
    setTicketTranscripts(db, ids.guild, ids.transcripts, 1);
    const ticket = await openFrom(seedPanel(db, { category: { mode: 'channel' } }));
    const channel = world.created[0];
    if (!channel) throw new Error('no channel');

    deleteChannel(channel);

    expect(getTicket(db, ids.guild, ticket.id)).toMatchObject({
      status: 'closed',
      closedBy: null,
      closeReason: deletedReason,
    });
    expect(container.ticketActivity?.has(channel.id)).toBe(false);
    expect(channel.messages.fetch).not.toHaveBeenCalled();
    expect(world.transcripts.send).not.toHaveBeenCalled();
    expect(world.dms.size).toBe(0);
  });

  it("drops a deleted channel's panel with its types and closes the thread tickets it held", async () => {
    const log = configLog(client, db);
    setTicketMaxOpen(db, ids.guild, 2, 1);
    const old = world.textChannel(ids.otherChannel, { name: 'old-help' });
    const target = seedPanel(db, { panel: { channelId: old.id } });
    // Opened before the panel moved to the deleted channel: its thread is elsewhere.
    const before = await openFrom(target);
    updateTicketPanel(db, ids.guild, target.panel.id, { channelId: ids.panelChannel }, 1);
    const inside = await openFrom(target);
    discordHas();

    deleteChannel(world.panelChannel);

    expect(getTicketPanel(db, ids.guild, target.panel.id)).toBeUndefined();
    expect(getTicketCategory(db, ids.guild, target.category.id)).toBeUndefined();
    await vi.waitFor(() =>
      expect(getTicket(db, ids.guild, inside.id)).toMatchObject({
        status: 'closed',
        closeReason: deletedReason,
      }),
    );
    expect(status(before)).toBe('open');
    await vi.waitFor(() =>
      expect(log.text()).toContain('The ticket panel **Support** was deleted with its channel'),
    );
  });

  it('closes the thread tickets a deleted channel held after their panel moved or went', async () => {
    setTicketMaxOpen(db, ids.guild, 3, 1);
    const old = world.textChannel(ids.otherChannel, { name: 'old-help' });
    const moved = seedPanel(db, { panel: { channelId: old.id } });
    const left = await openFrom(moved);
    updateTicketPanel(db, ids.guild, moved.panel.id, { channelId: ids.panelChannel }, 1);
    const stays = await openFrom(moved);
    // A panel deleted first: its tickets stay open until someone closes them.
    const dropped = seedPanel(db, { panel: { channelId: old.id }, category: { label: 'Billing' } });
    const orphan = await openFrom(dropped);
    deleteTicketPanel(db, ids.guild, dropped.panel.id);
    // A thread archived since the bot started is not cached, but Discord still has it.
    const archived = await openFrom(seedPanel(db), { id: ids.outsider, username: 'outsider' });
    client.channels.cache.delete(archived.channelId ?? '');
    const fetch = discordHas();

    deleteChannel(old);

    await vi.waitFor(() => {
      expect(getTicket(db, ids.guild, left.id)).toMatchObject({
        status: 'closed',
        closeReason: deletedReason,
      });
      expect(getTicket(db, ids.guild, orphan.id)).toMatchObject({
        status: 'closed',
        closeReason: deletedReason,
      });
    });
    expect(status(stays)).toBe('open');
    expect(status(archived)).toBe('open');
    // Only the threads the cache no longer has are checked with Discord.
    const asked = fetch.mock.calls.map(([id]) => id);
    expect(asked).not.toContain(stays.channelId);
    expect(asked).toContain(archived.channelId);
    expect(container.ticketActivity?.has(left.channelId ?? '')).toBe(false);
  });

  it('takes a deleted role off every ticket type it staffed, logging which', async () => {
    const log = configLog(client, db);
    const general = seedPanel(db);
    addTicketStaffRole(db, ids.guild, general.category.id, ids.otherRole);
    const billing = seedPanel(db, { category: { label: 'Billing' } });

    // A role no ticket type has changes nothing.
    client.emit(Events.GuildRoleDelete, { id: '400000000000000009', guild: world.guild } as never);
    client.emit(Events.GuildRoleDelete, { id: ids.staffRole, guild: world.guild } as never);

    expect(ticketStaffRoleIds(db, ids.guild, general.category.id)).toEqual([ids.otherRole]);
    expect(ticketStaffRoleIds(db, ids.guild, billing.category.id)).toEqual([]);
    await vi.waitFor(() => expect(log.send).toHaveBeenCalledOnce());
    expect(log.text()).toContain('no longer staff of');
    expect(log.text()).toContain('**General help**');
    expect(log.text()).toContain('**Billing**');
  });
});

describe('a member who leaves', () => {
  it('has their open tickets closed, with transcripts', async () => {
    setTicketTranscripts(db, ids.guild, ids.transcripts, 1);
    setTicketMaxOpen(db, ids.guild, 2, 1);
    const target = seedPanel(db);
    const first = await openFrom(target);
    const second = await openFrom(target);
    const other = await openFrom(target, { id: ids.outsider, username: 'outsider' });

    client.emit(Events.GuildMemberRemove, {
      guild: world.guild,
      user: { id: ids.opener, bot: false },
      joinedTimestamp: null,
    } as never);

    await vi.waitFor(() => expect(world.transcripts.send).toHaveBeenCalledTimes(2));
    for (const ticket of [first, second]) {
      expect(getTicket(db, ids.guild, ticket.id)).toMatchObject({
        status: 'closed',
        closedBy: null,
        closeReason: 'The member left the server',
      });
    }
    expect(status(other)).toBe('open');
  });
});
