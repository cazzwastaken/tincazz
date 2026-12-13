import { container } from '@sapphire/framework';
import { Events, MessageFlags } from 'discord.js';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import { openDatabase } from '../src/db/index.js';
import {
  createReminder,
  listCard,
  pendingReminders,
  type Reminder,
  reminderLimits,
  remindMessages,
} from '../src/features/reminders/index.js';
import { cardText } from './support/card.js';
import { testEnv } from './support/env.js';
import { makeChatInput } from './support/interaction.js';

let client: ReturnType<typeof createClient>;

beforeAll(async () => {
  client = createClient(testEnv);
  await client.stores.load();
});

// The command has a 3 s cooldown per user: each call moves the clock past it.
let clock = Date.UTC(2026, 11, 13);
beforeEach(() => {
  container.db = openDatabase(':memory:');
  vi.useFakeTimers({ toFake: ['Date'] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function tick() {
  clock += 10_000;
  vi.setSystemTime(clock);
}

const allowed = () => ({ has: () => true });
const denied = () => ({ has: () => false });

function channelStub(permissionsFor = allowed) {
  return {
    id: '3',
    type: 0,
    isDMBased: () => false,
    isThread: () => false,
    isTextBased: () => true,
    permissionsFor,
  };
}

function memberStub(id: string, timedOut = false) {
  return { id, isCommunicationDisabled: () => timedOut };
}

/** A `?remind` message in a server with the bot. */
function prefix(content: string, userId: string) {
  const channel = channelStub();
  const me = memberStub('9');
  const message = {
    content,
    createdTimestamp: 1000,
    author: { bot: false, id: userId },
    webhookId: null,
    system: false,
    guild: { id: '2', members: { me, fetchMe: async () => me } },
    guildId: '2',
    channelId: '3',
    channel,
    member: memberStub(userId),
    inGuild: () => true,
    client,
    reply: vi.fn(async (_payload: unknown) => ({})),
  };
  return message;
}

async function send(content: string, userId: string) {
  tick();
  const message = prefix(content, userId);
  client.emit(Events.MessageCreate, message as never);
  await vi.waitFor(() => expect(message.reply).toHaveBeenCalledTimes(1), { timeout: 3000 });
  return message.reply.mock.calls[0]?.[0] as { flags?: number } | undefined;
}

type Slash = ReturnType<typeof makeChatInput>;

/** `/remind <subcommand>`; `where` sets up a DM, a server without the bot, or one with it. */
function slash(
  subcommand: string,
  userId: string,
  options: Record<string, unknown>,
  where: 'dm' | 'no-bot' | 'server' = 'dm',
  setup: { channel?: ReturnType<typeof channelStub>; timedOut?: boolean } = {},
): Slash {
  const base = makeChatInput(client, { commandName: 'remind', userId, subcommand, options });
  if (where === 'dm') return Object.assign(base, { guildId: null, guild: null });
  if (where === 'no-bot') return Object.assign(base, { guild: null });
  const me = memberStub('9');
  return Object.assign(base, {
    guild: {
      id: '2',
      channels: { cache: new Map() },
      members: { me, cache: new Map(), fetch: async () => null },
    },
    channel: setup.channel ?? channelStub(),
    member: memberStub(userId, setup.timedOut),
  });
}

async function run(interaction: Slash) {
  tick();
  client.emit(Events.InteractionCreate, interaction as never);
  await vi.waitFor(() => expect(interaction.reply).toHaveBeenCalledTimes(1), { timeout: 3000 });
  const payload = (interaction.reply.mock.calls as unknown[][])[0]?.[0] as
    | { flags?: number }
    | undefined;
  // Every /remind reply is private.
  expect((payload?.flags ?? 0) & MessageFlags.Ephemeral).toBe(MessageFlags.Ephemeral);
  return payload;
}

const rows = (userId: string) => pendingReminders(container.db, userId);

describe('?remind', () => {
  it('sets a channel reminder and answers with its number', async () => {
    const reply = await send('?remind 1h stretch', '11');
    expect(cardText(reply)).toContain('#1');
    const [row] = rows('11');
    expect(row).toMatchObject({
      target: 'channel',
      guildId: '2',
      channelId: '3',
      text: 'stretch',
      intervalMs: null,
    });
    expect((row?.dueAt ?? 0) - (row?.createdAt ?? 0)).toBe(3_600_000);
  });

  it('sets a DM reminder with dm', async () => {
    await send('?remind dm 1h30m read', '12');
    expect(rows('12')[0]).toMatchObject({
      target: 'dm',
      guildId: null,
      channelId: null,
      text: 'read',
    });
  });

  it('keeps the text as written, quotes and line breaks included', async () => {
    await send('?remind dm 1h buy "milk"\n  and eggs', '18');
    expect(rows('18')[0]?.text).toBe('buy "milk"\n  and eggs');
  });

  it('answers an error card and stores nothing for bad input', async () => {
    const reply = await send('?remind 5m', '13');
    expect(cardText(reply)).toBe(remindMessages.noText);
    expect(rows('13')).toEqual([]);
  });

  it('points list to the private /remind list and never shows rows', async () => {
    await send('?remind dm 1h secret plan', '14');
    const reply = await send('?remind list', '14');
    const text = cardText(reply);
    expect(text).toBe(remindMessages.listPointer);
    expect(text).toContain('/remind list');
    expect(text).not.toContain('secret');
  });

  it('cancels once, then answers like a missing one', async () => {
    await send('?remind 1h stretch', '15');
    expect(cardText(await send('?remind cancel 1', '15'))).toContain('Cancelled #1');
    expect(rows('15')).toEqual([]);
    expect(cardText(await send('?remind cancel 1', '15'))).toContain('No reminder #1 of yours');
  });

  it("answers someone else's reminder like a missing one", async () => {
    await send('?remind 1h stretch', '16');
    expect(cardText(await send('?remind cancel 1', '17'))).toContain('No reminder #1 of yours');
    expect(rows('16')).toHaveLength(1);
  });
});

describe('/remind set', () => {
  it('stores a DM reminder from a DM, without a server', async () => {
    const reply = await run(slash('set', '21', { in: '30m', text: 'x' }));
    expect(cardText(reply)).toContain('#1');
    expect(rows('21')[0]).toMatchObject({ target: 'dm', guildId: null, channelId: null });
  });

  it('defaults to DM in a server without the bot and refuses where:channel there', async () => {
    await run(slash('set', '22', { in: '30m', text: 'x' }, 'no-bot'));
    expect(rows('22')[0]).toMatchObject({ target: 'dm', guildId: null });
    const reply = await run(
      slash('set', '23', { in: '30m', text: 'x', where: 'channel' }, 'no-bot'),
    );
    expect(cardText(reply)).toBe(remindMessages.channelWithoutBot);
    expect(rows('23')).toEqual([]);
  });

  it('defaults to the channel in a server with the bot', async () => {
    await run(slash('set', '24', { in: '30m', text: 'x' }, 'server'));
    expect(rows('24')[0]).toMatchObject({ target: 'channel', guildId: '2', channelId: '3' });
  });

  it('refuses a channel the bot or the user cannot post in', async () => {
    const botBlocked = slash('set', '25', { in: '30m', text: 'x' }, 'server', {
      channel: channelStub(denied),
    });
    expect(cardText(await run(botBlocked))).toBe(remindMessages.botCannotPost);
    const timedOut = slash('set', '25', { in: '30m', text: 'x' }, 'server', { timedOut: true });
    expect(cardText(await run(timedOut))).toBe(remindMessages.youCannotPost);
    expect(rows('25')).toEqual([]);
  });

  it('refuses a bad time, a short repeat and blank text', async () => {
    expect(cardText(await run(slash('set', '26', { in: 'soon', text: 'x' })))).toBe(
      remindMessages.badDelay,
    );
    expect(cardText(await run(slash('set', '26', { in: '1h', text: 'x', every: '30m' })))).toBe(
      remindMessages.intervalTooShort,
    );
    expect(cardText(await run(slash('set', '26', { in: '1h', text: 'x', every: 'often' })))).toBe(
      remindMessages.badInterval,
    );
    expect(cardText(await run(slash('set', '26', { in: '1h', text: '   ' })))).toBe(
      remindMessages.noText,
    );
    expect(rows('26')).toEqual([]);
  });

  it('stores a repeat interval', async () => {
    const reply = await run(slash('set', '27', { in: '1h', text: 'x', every: '1d' }));
    expect(rows('27')[0]).toMatchObject({ intervalMs: 86_400_000 });
    expect(cardText(reply)).toContain('1 day');
  });

  it('refuses the reminder past the cap', async () => {
    for (let i = 0; i < reminderLimits.maxPendingPerUser; i++) {
      createReminder(
        container.db,
        {
          userId: '28',
          text: `r${i}`,
          sourceUrl: null,
          target: 'dm',
          guildId: null,
          channelId: null,
          delayMs: 3_600_000,
          intervalMs: null,
        },
        Date.now(),
      );
    }
    const reply = await run(slash('set', '28', { in: '30m', text: 'x' }));
    expect(cardText(reply)).toBe(remindMessages.cap);
    expect(rows('28')).toHaveLength(reminderLimits.maxPendingPerUser);
  });
});

describe('/remind list and cancel', () => {
  it('lists only the own pending reminders, privately', async () => {
    await run(slash('set', '31', { in: '2h', text: 'later one' }));
    await run(slash('set', '31', { in: '1h', text: 'sooner one' }));
    await run(slash('set', '32', { in: '1h', text: 'not mine' }));
    const text = cardText(await run(slash('list', '31', {})));
    expect(text).toContain('sooner one');
    expect(text).toContain('later one');
    expect(text.indexOf('sooner one')).toBeLessThan(text.indexOf('later one'));
    expect(text).not.toContain('not mine');
  });

  it('cancels by id and answers like a missing one after', async () => {
    await run(slash('set', '33', { in: '1h', text: 'x' }));
    expect(cardText(await run(slash('cancel', '33', { id: 1 })))).toContain('Cancelled #1');
    expect(cardText(await run(slash('cancel', '33', { id: 1 })))).toContain(
      'No reminder #1 of yours',
    );
  });

  it('autocompletes the own reminders as #id · text', async () => {
    await run(slash('set', '34', { in: '1h', text: 'water the plants' }));
    await run(slash('set', '35', { in: '1h', text: 'not mine' }));
    await run(slash('set', '34', { in: '2h', text: 'y'.repeat(200) }));
    const respond = vi.fn(async (_choices: unknown) => undefined);
    const interaction = {
      isAutocomplete: () => true,
      isChatInputCommand: () => false,
      isContextMenuCommand: () => false,
      isMessageComponent: () => false,
      isModalSubmit: () => false,
      commandName: 'remind',
      commandId: '1',
      client,
      guildId: null,
      guild: null,
      user: { id: '34' },
      options: { getFocused: () => '' },
      respond,
    };
    client.emit(Events.InteractionCreate, interaction as never);
    await vi.waitFor(() => expect(respond).toHaveBeenCalledTimes(1), { timeout: 3000 });
    const choices = respond.mock.calls[0]?.[0] as { name: string; value: number }[];
    expect(choices).toHaveLength(2);
    expect(choices[0]).toEqual({ name: '#1 · water the plants', value: 1 });
    expect(choices[1]?.value).toBe(3);
    expect(choices[1]?.name.length).toBeLessThanOrEqual(100);
  });
});

describe('listCard', () => {
  it('stays within a text display for a full list of long reminders', () => {
    const now = Date.UTC(2026, 11, 13);
    const full: Reminder[] = Array.from({ length: reminderLimits.maxPendingPerUser }, (_, i) => ({
      id: 1_000_000 + i,
      userId: '1',
      text: `line one\n${'w'.repeat(reminderLimits.maxTextLength)}`,
      sourceUrl: null,
      target: 'channel',
      guildId: '123456789012345678',
      channelId: '123456789012345678',
      status: 'pending',
      dueAt: now + 300 * 86_400_000,
      nextTryAt: now + 300 * 86_400_000,
      intervalMs: 300 * 86_400_000,
      tries: 0,
      firedAt: null,
      createdAt: now,
    }));
    const text = cardText({ components: [listCard(full, now)] });
    expect(text.length).toBeLessThan(4000);
    expect(text).not.toContain('w'.repeat(81));
    expect(text).toContain('line one');
  });

  it('says so when there is nothing pending', () => {
    expect(cardText({ components: [listCard([], 0)] })).toBe(remindMessages.listEmpty);
  });
});
