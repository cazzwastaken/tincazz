import { container } from '@sapphire/framework';
import {
  ChannelType,
  MessageFlags,
  type ModalBuilder,
  OverwriteType,
  PermissionFlagsBits,
  PermissionsBitField,
  RESTJSONErrorCodes,
  ThreadAutoArchiveDuration,
} from 'discord.js';
import * as fc from 'fast-check';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import type { Db } from '../src/db/index.js';
import { ticketAccessBits, ticketLimits } from '../src/features/tickets/config.js';
import {
  encodeTicketId,
  getTicket,
  type OpenRequest,
  openRefusal,
  openTicket,
  readTicketAnswers,
  ticketPanels,
  ticketQuestionList,
} from '../src/features/tickets/index.js';
import { pressAgain } from '../src/features/tickets/interactions.js';
import { ticketTypeGone } from '../src/features/tickets/open.js';
import {
  addTicketStaffRole,
  deleteTicketPanel,
  removeTicketCategory,
  setTicketMaxOpen,
  type TicketCategory,
  type TicketPanel,
  ticketAnswers,
} from '../src/features/tickets/store.js';
import { cardButtons, cardText } from './support/card.js';
import { testDatabase } from './support/db.js';
import { testEnv } from './support/env.js';
import {
  discordError,
  ids,
  interact,
  memberBits,
  type Payload,
  resetTickets,
  seedPanel,
  snowflake,
  type TicketWorld,
  ticketButton,
  ticketModal,
  ticketWorld,
} from './support/tickets.js';

let client: ReturnType<typeof createClient>;
let db: Db;
let world: TicketWorld;
const now = Date.UTC(2026, 0, 2);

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
  vi.restoreAllMocks();
  ticketPanels.reset();
});

type Target = { panel: TicketPanel; category: TicketCategory };

function request(target: Target, overrides: Partial<OpenRequest> = {}): OpenRequest {
  return {
    guild: world.asGuild,
    user: { id: ids.opener, username: 'Opener Person' },
    panelId: target.panel.id,
    categoryId: target.category.id,
    creationId: snowflake(),
    answers: [],
    permissions: new PermissionsBitField(memberBits),
    ...overrides,
  };
}

const openId = ({ panel, category }: Target) =>
  encodeTicketId({ kind: 'open', guildId: ids.guild, panelId: panel.id, categoryId: category.id });

const header = (place: { send: { mock: { calls: unknown[][] } } }) =>
  place.send.mock.calls[0]?.[0] as Payload;

describe('opening a thread ticket', () => {
  it('opens a private thread with the opener and the staff, and posts its first message', async () => {
    const target = seedPanel(db, { category: { welcome: 'Tell us **everything**' } });
    const result = await openTicket(db, request(target), now);
    const [thread] = world.opened;
    if (!thread) throw new Error('no thread');
    expect(result).toEqual({ ok: true, channelId: thread.id });
    expect(world.panelChannel.threads.create).toHaveBeenCalledWith({
      name: 'ticket-1-opener-person',
      type: ChannelType.PrivateThread,
      invitable: false,
      autoArchiveDuration: ThreadAutoArchiveDuration.OneWeek,
      reason: `Ticket #1 opened by ${ids.opener}`,
    });
    // The opener, then the staff role's members by hand; its bot member is left out.
    expect(thread.members.add.mock.calls.map(([id]) => id)).toEqual([ids.opener, ids.staff]);
    expect(thread.send).toHaveBeenCalledOnce();
    const first = header(thread);
    expect(first.allowedMentions).toEqual({ users: [ids.opener], roles: [ids.staffRole] });
    const text = cardText(first);
    expect(text).toContain('## 🎫 Ticket #1 · General help');
    expect(text).toContain(`Opened by <@${ids.opener}>`);
    expect(text).toContain(`Staff: <@&${ids.staffRole}>`);
    expect(text).toContain('Tell us \\*\\*everything\\*\\*');
    expect(cardButtons(first)).toEqual([
      encodeTicketId({ kind: 'claim', guildId: ids.guild, ticketId: 1 }),
      encodeTicketId({ kind: 'close', guildId: ids.guild, ticketId: 1 }),
    ]);
    expect(getTicket(db, ids.guild, 1)).toMatchObject({
      status: 'open',
      mode: 'thread',
      openerId: ids.opener,
      channelId: thread.id,
      headerMessageId: thread.history[0]?.id,
    });
    expect(container.ticketActivity?.get(thread.id)).toMatchObject({ id: 1 });
  });

  it('records the first message before adding the staff, so a restart keeps the ticket', async () => {
    const target = seedPanel(db);
    const create = world.panelChannel.threads.create.getMockImplementation();
    if (!create) throw new Error('no thread stub');
    const seen: unknown[] = [];
    world.panelChannel.threads.create.mockImplementation(async (options) => {
      const thread = await create(options);
      const add = thread.members.add.getMockImplementation();
      thread.members.add.mockImplementation(async (id: string) => {
        if (id === ids.staff) {
          const row = getTicket(db, ids.guild, 1);
          seen.push([row?.status, row?.headerMessageId === thread.history[0]?.id]);
        }
        return add ? add(id) : id;
      });
      return thread;
    });
    expect(await openTicket(db, request(target), now)).toMatchObject({ ok: true });
    expect(seen).toEqual([['opening', true]]);
  });

  it('answers the panel button privately with a link to the new ticket', async () => {
    const target = seedPanel(db);
    const press = await interact(
      client,
      ticketButton(client, world, openId(target), { userId: ids.opener }),
    );
    expect(press.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
    expect(cardText(press.editReply.mock.calls[0]?.[0])).toBe(
      `Your ticket is open: <#${world.opened[0]?.id}>`,
    );
    expect(getTicket(db, ids.guild, 1)?.creationId).toBe(press.id);
  });

  it('refuses a member who could not talk in a thread, before anything is made', async () => {
    const target = seedPanel(db);
    const permissions = new PermissionsBitField(
      memberBits & ~PermissionFlagsBits.SendMessagesInThreads,
    );
    const result = await openTicket(db, request(target, { permissions }), now);
    expect(result).toMatchObject({ ok: false, reason: expect.stringContaining("can't send") });
    expect(world.opened).toEqual([]);
    expect(getTicket(db, ids.guild, 1)).toBeUndefined();
  });
});

describe('opening a channel ticket', () => {
  it('opens a channel only the opener, the staff and the bot see, under its category', async () => {
    const target = seedPanel(db, {
      category: { mode: 'channel', parentId: ids.parent, pingStaff: false },
    });
    // A staff role deleted from the server meanwhile is left out.
    addTicketStaffRole(db, ids.guild, target.category.id, '400000000000000009');
    const result = await openTicket(db, request(target), now);
    const [channel] = world.created;
    if (!channel) throw new Error('no channel');
    expect(result).toEqual({ ok: true, channelId: channel.id });
    expect(world.guild.channels.create).toHaveBeenCalledWith({
      name: 'ticket-1-opener-person',
      type: ChannelType.GuildText,
      parent: ids.parent,
      permissionOverwrites: [
        { id: ids.guild, type: OverwriteType.Role, deny: PermissionFlagsBits.ViewChannel },
        { id: ids.opener, type: OverwriteType.Member, allow: ticketAccessBits },
        { id: ids.staffRole, type: OverwriteType.Role, allow: ticketAccessBits },
        { id: ids.bot, type: OverwriteType.Member, allow: ticketAccessBits },
      ],
      reason: `Ticket #1 opened by ${ids.opener}`,
    });
    expect(world.panelChannel.threads.create).not.toHaveBeenCalled();
    expect(header(channel).allowedMentions).toEqual({ users: [ids.opener], roles: [] });
    expect(getTicket(db, ids.guild, 1)).toMatchObject({ mode: 'channel', channelId: channel.id });
  });

  it('opens at the top of the channel list without a category', async () => {
    await openTicket(db, request(seedPanel(db, { category: { mode: 'channel' } })), now);
    expect(world.guild.channels.create.mock.calls[0]?.[0]).not.toHaveProperty('parent');
  });
});

describe('open refusals', () => {
  it('holds a member to their open ticket limit, linking what they have open', async () => {
    const target = seedPanel(db);
    const first = await openTicket(db, request(target), now);
    if (!first.ok) throw new Error(first.reason);
    const limited = `You already have an open ticket: <#${first.channelId}>. Close it before opening another.`;
    expect(await openTicket(db, request(target), now)).toEqual({ ok: false, reason: limited });
    expect(world.opened).toHaveLength(1);
    // The same refusal before a form is shown, so nobody fills one in for nothing.
    expect(
      openRefusal(db, target.category, ids.opener, new PermissionsBitField(memberBits), now)
        ?.reason,
    ).toBe(limited);
    // Others still open theirs.
    const other = await openTicket(
      db,
      request(target, { user: { id: ids.outsider, username: 'outsider' } }),
      now,
    );
    expect(other.ok).toBe(true);

    setTicketMaxOpen(db, ids.guild, 2, 1);
    const later = now + ticketLimits.openCooldownMs;
    const second = await openTicket(db, request(target), later);
    if (!second.ok) throw new Error(second.reason);
    expect(await openTicket(db, request(target), later)).toEqual({
      ok: false,
      reason: `You already have 2 open tickets, the most this server allows: <#${first.channelId}>, <#${second.channelId}>.`,
    });
  });

  it('makes a member wait between tickets, before the form and at the open', async () => {
    const target = seedPanel(db);
    setTicketMaxOpen(db, ids.guild, 3, 1);
    await openTicket(db, request(target), now);
    const end = now + ticketLimits.openCooldownMs;
    const wait = `You opened a ticket just now. You can open another <t:${Math.floor(end / 1000)}:R>.`;
    const permissions = new PermissionsBitField(memberBits);
    expect(openRefusal(db, target.category, ids.opener, permissions, end - 1)).toEqual({
      reason: wait,
    });
    expect(await openTicket(db, request(target), end - 1)).toEqual({ ok: false, reason: wait });
    expect(world.opened).toHaveLength(1);
    expect(openRefusal(db, target.category, ids.opener, permissions, end)).toBeUndefined();
    expect((await openTicket(db, request(target), end)).ok).toBe(true);
  });

  it('finds the ticket a retried open already made', async () => {
    const target = seedPanel(db);
    const first = await openTicket(db, request(target, { creationId: 'press-1' }), now);
    expect(await openTicket(db, request(target, { creationId: 'press-1' }), now)).toEqual(first);
    expect(world.opened).toHaveLength(1);
  });

  it('refuses a ticket type or panel that was removed, privately', async () => {
    const target = seedPanel(db);
    const other = seedPanel(db, { panel: { channelId: ids.otherChannel } });
    // A type from another panel is not offered on this one.
    expect(await openTicket(db, request(target, { categoryId: other.category.id }), now)).toEqual({
      ok: false,
      reason: ticketTypeGone,
    });
    removeTicketCategory(db, ids.guild, target.category.id);
    expect(await openTicket(db, request(target), now)).toEqual({
      ok: false,
      reason: ticketTypeGone,
    });
    deleteTicketPanel(db, ids.guild, other.panel.id);
    expect(await openTicket(db, request(other), now)).toEqual({
      ok: false,
      reason: ticketTypeGone,
    });
    const press = await interact(
      client,
      ticketButton(client, world, openId(target), { userId: ids.opener }),
    );
    const reply = press.reply.mock.calls[0]?.[0] as { flags: number };
    expect(reply.flags & MessageFlags.Ephemeral).toBe(MessageFlags.Ephemeral);
    expect(cardText(reply)).toBe(ticketTypeGone);
    expect(world.opened).toEqual([]);
  });
});

describe('at the limit, with a ticket whose thread is gone', () => {
  /** An open ticket whose thread was deleted unnoticed: discord.js still has it cached. */
  async function goneTicket(options: Parameters<typeof seedPanel>[1] = {}) {
    const target = seedPanel(db, options);
    const first = await openTicket(db, request(target), now);
    if (!first.ok) throw new Error(first.reason);
    world.channels.delete(first.channelId);
    return { target, channelId: first.channelId };
  }

  /** What Discord answers about a channel: `force` skips the stale cache. */
  const discordSays = (code?: RESTJSONErrorCodes) =>
    vi.spyOn(client.channels, 'fetch').mockImplementation(async (id, options) => {
      if (!options?.force) return client.channels.cache.get(id) ?? null;
      if (code) throw discordError(code);
      const found = world.channels.get(id);
      if (!found) throw discordError(RESTJSONErrorCodes.UnknownChannel, 404);
      return found as never;
    });

  it('closes it and opens the new one from the button', async () => {
    const { target } = await goneTicket();
    discordSays();
    const press = await interact(
      client,
      ticketButton(client, world, openId(target), { userId: ids.opener }),
    );
    expect(cardText(press.editReply.mock.calls[0]?.[0])).toBe(
      `Your ticket is open: <#${world.opened[1]?.id}>`,
    );
    expect(getTicket(db, ids.guild, 1)?.status).toBe('closed');
    expect(getTicket(db, ids.guild, 2)?.status).toBe('open');
  });

  it('closes it and asks for another press when the type has a form, which then shows', async () => {
    const { target } = await goneTicket({ questions: [{ label: 'What happened?' }] });
    discordSays();
    const press = () =>
      interact(client, ticketButton(client, world, openId(target), { userId: ids.opener }));
    const first = await press();
    expect(first.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
    expect(first.showModal).not.toHaveBeenCalled();
    expect(cardText(first.editReply.mock.calls[0]?.[0])).toBe(pressAgain);
    expect(getTicket(db, ids.guild, 1)?.status).toBe('closed');
    expect((await press()).showModal).toHaveBeenCalledOnce();
  });

  it('still refuses when Discord does not say the thread is gone', async () => {
    const { target, channelId } = await goneTicket();
    discordSays(RESTJSONErrorCodes.MissingAccess);
    expect(await openTicket(db, request(target), now)).toMatchObject({
      ok: false,
      reason: expect.stringContaining(`<#${channelId}>`),
    });
    expect(getTicket(db, ids.guild, 1)?.status).toBe('open');
  });

  it('asks Discord nothing for a member below their limit', async () => {
    const { target } = await goneTicket();
    setTicketMaxOpen(db, ids.guild, 2, 1);
    const fetch = discordSays();
    const later = now + ticketLimits.openCooldownMs;
    expect((await openTicket(db, request(target), later)).ok).toBe(true);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('open failures', () => {
  it('keeps the number while the thread it could not delete exists', async () => {
    const target = seedPanel(db);
    const create = world.panelChannel.threads.create.getMockImplementation();
    if (!create) throw new Error('no implementation');
    world.panelChannel.threads.create.mockImplementationOnce(async (options) => {
      const thread = await create(options);
      thread.send.mockRejectedValueOnce(new Error('socket hang up'));
      thread.delete.mockRejectedValueOnce(discordError(RESTJSONErrorCodes.MissingPermissions));
      return thread;
    });
    expect((await openTicket(db, request(target), now)).ok).toBe(false);
    expect(getTicket(db, ids.guild, 1)).toMatchObject({
      status: 'opening',
      channelId: world.opened[0]?.id,
    });
    // It holds the member back no more than any failed open.
    expect((await openTicket(db, request(target), now)).ok).toBe(true);
    expect(getTicket(db, ids.guild, 2)?.status).toBe('open');
  });

  it('gives the number back and deletes the thread when Discord refuses its first message', async () => {
    const target = seedPanel(db);
    const create = world.panelChannel.threads.create.getMockImplementation();
    if (!create) throw new Error('no implementation');
    world.panelChannel.threads.create.mockImplementationOnce(async (options) => {
      const thread = await create(options);
      thread.send.mockRejectedValueOnce(discordError(RESTJSONErrorCodes.MissingPermissions));
      return thread;
    });
    expect(await openTicket(db, request(target), now)).toEqual({
      ok: false,
      reason: "I'm missing permissions to open tickets here. Please tell the staff.",
    });
    const [failed] = world.opened;
    expect(failed?.delete).toHaveBeenCalledOnce();
    expect(getTicket(db, ids.guild, 1)).toBeUndefined();
    expect(container.ticketActivity?.has(failed?.id ?? '')).toBe(false);
    // Nothing counts against the member: the next try opens ticket #1.
    const retry = await openTicket(db, request(target), now);
    expect(retry).toEqual({ ok: true, channelId: world.opened[1]?.id });
    expect(getTicket(db, ids.guild, 1)?.status).toBe('open');
  });

  it('says so when the server has no room for another channel', async () => {
    const target = seedPanel(db, { category: { mode: 'channel' } });
    world.guild.channels.create.mockRejectedValueOnce(
      discordError(RESTJSONErrorCodes.MaximumNumberOfGuildChannelsReached, 400),
    );
    expect(await openTicket(db, request(target), now)).toEqual({
      ok: false,
      reason:
        'This server has too many channels or threads for a new ticket right now. Please tell the staff.',
    });
    expect(getTicket(db, ids.guild, 1)).toBeUndefined();
  });

  it('gives a plain retry hint for anything else, such as a panel channel that is gone', async () => {
    const target = seedPanel(db);
    world.channels.delete(ids.panelChannel);
    expect(await openTicket(db, request(target), now)).toEqual({
      ok: false,
      reason: "I couldn't open your ticket. Try again in a moment, or ask the staff.",
    });
    expect(getTicket(db, ids.guild, 1)).toBeUndefined();
  });
});

describe('intake forms', () => {
  it('shows the form first, then opens the ticket with the answers', async () => {
    const target = seedPanel(db, {
      questions: [
        { label: 'What happened?', placeholder: 'Tell us', style: 'paragraph' },
        { label: 'Who was it?', style: 'short', required: false },
      ],
    });
    const press = await interact(
      client,
      ticketButton(client, world, openId(target), { userId: ids.opener }),
    );
    expect(press.deferReply).not.toHaveBeenCalled();
    expect(world.opened).toEqual([]);
    const formId = encodeTicketId({
      kind: 'form',
      guildId: ids.guild,
      panelId: target.panel.id,
      categoryId: target.category.id,
    });
    const modal = (press.showModal.mock.calls as unknown as [[ModalBuilder]])[0][0].toJSON();
    expect(modal).toMatchObject({ custom_id: formId, title: 'General help' });
    expect(JSON.stringify(modal.components)).toContain('What happened?');
    const inputs = modal.components.map(
      (label) => (label as unknown as { component: Record<string, unknown> }).component,
    );
    expect(inputs).toMatchObject([
      { custom_id: 'q1', required: true, max_length: 1000, placeholder: 'Tell us' },
      { custom_id: 'q2', required: false, max_length: 200 },
    ]);

    // The optional answer is left out of the submit, as Discord does with an empty one.
    const submit = await interact(
      client,
      ticketModal(client, world, formId, { q1: 'It broke.\nTwice.' }, { userId: ids.opener }),
    );
    expect(submit.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
    const [thread] = world.opened;
    if (!thread) throw new Error('no thread');
    expect(cardText(submit.editReply.mock.calls[0]?.[0])).toBe(
      `Your ticket is open: <#${thread.id}>`,
    );
    expect(cardText(header(thread))).toContain(
      '**What happened?**\n> It broke.\n> Twice.\n\n**Who was it?**\n> -',
    );
    expect(ticketAnswers(getTicket(db, ids.guild, 1) ?? { answers: '' })).toEqual([
      { question: 'What happened?', answer: 'It broke.\nTwice.' },
      { question: 'Who was it?', answer: '' },
    ]);
  });

  it('keeps answers from pinging anyone or breaking out of their quote', async () => {
    const hostile = fc.constantFrom(
      '@everyone',
      '@here',
      `<@${ids.outsider}>`,
      `<@&${ids.otherRole}>`,
      '<#300000000000000001>',
      '<t:0:R>',
      '</ticket close:1>',
      '<:emoji:123456789012345678>',
      '# Heading',
      '- item',
      '1. item',
      '> quote',
      '[click](https://evil.example)',
      '```',
      '**bold** __under__',
      '\\',
      '\n',
      '\n\n\n',
      '\r\n',
      '\u2028',
      '\u202e',
      '\u0000',
    );
    const typed = fc
      .array(fc.oneof(fc.string({ unit: 'binary', maxLength: 30 }), hostile), { maxLength: 6 })
      .map((parts) => parts.join(''));
    await fc.assert(
      fc.property(fc.array(typed, { minLength: 1, maxLength: 5 }), async (raw) => {
        const formDb = testDatabase();
        resetTickets(formDb);
        world = ticketWorld();
        const target = seedPanel(formDb, {
          questions: raw.map((_, index) => ({ style: index % 2 ? 'short' : 'paragraph' })),
        });
        const questions = ticketQuestionList(formDb, ids.guild, target.category.id);
        const answers = readTicketAnswers(
          questions,
          (inputId) => raw[Number(inputId.slice(1)) - 1] ?? null,
        );
        const result = await openTicket(formDb, request(target, { answers }), now);
        expect(result.ok).toBe(true);
        const sent = header(world.opened[0] ?? { send: { mock: { calls: [] } } });
        // Only the opener and the staff role can be pinged, whatever the answers say.
        expect(sent.allowedMentions).toEqual({ users: [ids.opener], roles: [ids.staffRole] });

        const lines = cardText(sent).split('\n');
        expect(lines.slice(0, 3)).toEqual([
          '## 🎫 Ticket #1 · General help',
          expect.stringMatching(new RegExp(`^Opened by <@${ids.opener}> <t:\\d+:R>$`)),
          `Staff: <@&${ids.staffRole}>`,
        ]);
        const stored = ticketAnswers(getTicket(formDb, ids.guild, 1) ?? { answers: '' });
        expect(stored).toHaveLength(raw.length);
        let at = 3;
        for (const [index, { answer }] of stored.entries()) {
          // Stored bounded and without invisible or control characters but line breaks.
          expect(answer.length).toBeLessThanOrEqual(index % 2 ? 200 : 1000);
          expect(answer.replaceAll('\n', '')).not.toMatch(/[\p{Cc}\u202e]/u);
          expect(lines[at++]).toBe('');
          expect(lines[at++]).toBe(`**Question ${index + 1}**`);
          for (let line = 0; line < (answer ? answer.split('\n').length : 1); line++) {
            const shown = lines[at++] ?? '';
            expect(shown.startsWith('> ')).toBe(true);
            // Every `<` is escaped (an odd run of backslashes before it): no mention renders.
            for (const match of shown.matchAll(/(\\*)</gu)) {
              expect((match[1] ?? '').length % 2).toBe(1);
            }
          }
        }
        expect(at).toBe(lines.length);
      }),
      { numRuns: 40 },
    );
  });
});
