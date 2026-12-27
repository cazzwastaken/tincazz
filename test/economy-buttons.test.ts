import { container } from '@sapphire/framework';
import { ChannelType, Events, MessageFlags } from 'discord.js';
import * as fc from 'fast-check';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import { dailyReminderText } from '../src/features/economy/daily-reminder.js';
import {
  claimDaily,
  decodeEconomyButton,
  encodeEconomyButton,
  findWallet,
  getOrCreateWallet,
} from '../src/features/economy/index.js';
import {
  createReminder,
  pendingReminders,
  reminderLimits,
  remindMessages,
} from '../src/features/reminders/index.js';
import { setStoredPrefix } from '../src/features/settings/prefix.js';
import { cardButtons, cardText } from './support/card.js';
import { testDatabase } from './support/db.js';
import { testEnv } from './support/env.js';
import { makeButton } from './support/interaction.js';
import { expectLedgerConsistent } from './support/ledger.js';

const DAY = 86_400_000;
const HOUR = 3_600_000;
const NOW = 20_000 * DAY + 5 * HOUR;
const MIDNIGHT = 20_001 * DAY;

let client: ReturnType<typeof createClient>;

beforeAll(async () => {
  client = createClient(testEnv);
  await client.stores.load();
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  container.db = testDatabase();
});

afterEach(() => {
  vi.useRealTimers();
});

function message(content: string) {
  return {
    id: `m-${content}-${Math.random()}`,
    content,
    createdTimestamp: 1000,
    author: { bot: false, id: '1' },
    webhookId: null,
    system: false,
    guild: { id: '2', members: { me: { id: '9' }, fetchMe: async () => ({ id: '9' }) } },
    guildId: '2',
    channelId: '3',
    inGuild: () => true,
    channel: {
      id: '3',
      type: ChannelType.GuildText,
      isThread: () => false,
      isDMBased: () => false,
      permissionsFor: () => ({ has: () => true }),
    },
    member: { id: '1' },
    client,
    reply: vi.fn(async (_payload: unknown) => ({})),
  };
}

async function send(content: string) {
  const sent = message(content);
  client.emit(Events.MessageCreate, sent as never);
  await vi.waitFor(() => expect(sent.reply).toHaveBeenCalledTimes(1), { timeout: 3000 });
  return sent.reply.mock.calls[0]?.[0] as unknown;
}

describe('prefix claims', () => {
  it('?daily claims once, with the card buttons for the author', async () => {
    const first = await send('?daily');
    expect(cardText(first)).toContain('## Daily claimed');
    expect(cardButtons(first)).toEqual(['eco:collect:1', 'eco:remind:1']);
    expect(findWallet(container.db, '2', '1')?.balance).toBe(1_475);

    expect(cardText(await send('?daily'))).toContain("You already claimed today's daily.");
    expect(findWallet(container.db, '2', '1')?.balance).toBe(1_475);
  });

  it('?collect pays the stacked hours once', async () => {
    getOrCreateWallet(container.db, '2', '1', NOW - 3 * HOUR);
    expect(cardText(await send('?collect'))).toContain('+75 coins · 3 hours stacked');
    expect(cardText(await send('?collect'))).toContain('Nothing to collect yet.');
    expectLedgerConsistent(container.db);
  });

  it('?collect without a wallet pays once the hour it announced has passed', async () => {
    expect(cardText(await send('?collect'))).toContain('Nothing to collect yet.');
    vi.setSystemTime(NOW + HOUR);
    expect(cardText(await send('?collect'))).toContain('+25 coins · 1 hour stacked');
    expectLedgerConsistent(container.db);
  });

  it('?bailout refuses a funded wallet and pays a broke one', async () => {
    getOrCreateWallet(container.db, '2', '1', NOW);
    expect(cardText(await send('?bailout'))).toContain('Bailout is only for balances under');
    container.db.$client.prepare('update wallets set balance = 0').run();
    expect(cardText(await send('?bailout'))).toContain('+200 coins');
    expect(findWallet(container.db, '2', '1')?.balance).toBe(200);
  });

  it("follows the server's own prefix", async () => {
    setStoredPrefix(container.db, '2', '!', 1);
    expect(cardText(await send('!daily'))).toContain('## Daily claimed');
  });
});

async function press(action: 'collect' | 'remind', userId = '1', owner = '1') {
  const interaction = Object.assign(
    makeButton(client, { customId: encodeEconomyButton({ action, userId: owner }), userId }),
    { guild: { id: '2', name: 'Test Server' } },
  );
  client.emit(Events.InteractionCreate, interaction as never);
  await vi.waitFor(() => expect(interaction.reply).toHaveBeenCalledTimes(1), { timeout: 3000 });
  const payload = interaction.reply.mock.calls[0]?.[0] as { flags: number };
  return { text: cardText(payload), private: (payload.flags & MessageFlags.Ephemeral) !== 0 };
}

describe('the Collect button', () => {
  it("runs the owner's collect, and only once", async () => {
    getOrCreateWallet(container.db, '2', '1', NOW - 2 * HOUR);
    const first = await press('collect');
    expect(first).toMatchObject({ private: false });
    expect(first.text).toContain('+50 coins');
    const second = await press('collect');
    expect(second.private).toBe(true);
    expect(second.text).toContain('Nothing to collect yet.');
    expect(findWallet(container.db, '2', '1')?.balance).toBe(1_050);
  });

  it('refuses another user privately and moves nothing', async () => {
    getOrCreateWallet(container.db, '2', '1', NOW - 2 * HOUR);
    const other = await press('collect', '5');
    expect(other.private).toBe(true);
    expect(other.text).toContain('not your daily card');
    expect(findWallet(container.db, '2', '1')?.balance).toBe(1_000);
    expect(findWallet(container.db, '2', '5')).toBeUndefined();
  });
});

describe('the Remind me button', () => {
  it('saves one DM reminder for the next UTC midnight, with the streak deadline', async () => {
    claimDaily(container.db, '2', '1', NOW - DAY);
    claimDaily(container.db, '2', '1', NOW);
    const first = await press('remind');
    expect(first.private).toBe(true);
    const again = await press('remind');
    expect(again.private).toBe(true);
    expect(again.text).toContain(dailyReminderText.duplicate);

    const [row, ...rest] = pendingReminders(container.db, '1');
    expect(rest).toEqual([]);
    expect(row).toMatchObject({ target: 'dm', guildId: null, dueAt: MIDNIGHT, intervalMs: null });
    // Claimable on the day that starts at `dueAt`; a claim after it would reset the streak.
    const deadline = (MIDNIGHT + DAY) / 1000;
    expect(row?.text).toContain(`<t:${deadline}:f> to keep your 2-day streak in Test Server`);
    expect(claimDaily(container.db, '2', '1', deadline * 1000 - 1).streak).toBe(3);
  });

  it('does not reuse an older reminder snoozed into the same day', async () => {
    claimDaily(container.db, '2', '1', NOW - DAY);
    vi.setSystemTime(NOW - DAY);
    await press('remind');
    const [old] = pendingReminders(container.db, '1');
    // As a snooze would leave it: pending, due on the day after today's claim.
    container.db.$client
      .prepare('update reminders set due_at = ?, next_try_at = ?')
      .run(MIDNIGHT + HOUR, MIDNIGHT + HOUR);
    vi.setSystemTime(NOW);
    claimDaily(container.db, '2', '1', NOW);

    expect((await press('remind')).text).not.toContain(dailyReminderText.duplicate);
    const rows = pendingReminders(container.db, '1');
    expect(rows).toHaveLength(2);
    expect(rows.find((row) => row.id !== old?.id)?.text).toContain(
      `<t:${(MIDNIGHT + DAY) / 1000}:f> to keep your 2-day streak`,
    );
  });

  it('keeps one reminder per server', async () => {
    createReminder(
      container.db,
      {
        userId: '1',
        // The same due day and deadline, from another server.
        text: `${dailyReminderText.lead} <t:${(MIDNIGHT + DAY) / 1000}:f>`,
        sourceUrl: 'https://discord.com/channels/8/3/m1',
        target: 'dm',
        guildId: null,
        channelId: null,
        delayMs: MIDNIGHT - NOW,
        intervalMs: null,
      },
      NOW,
    );
    claimDaily(container.db, '2', '1', NOW);
    await press('remind');
    expect(pendingReminders(container.db, '1')).toHaveLength(2);
  });

  it('schedules nothing from a stale card', async () => {
    claimDaily(container.db, '2', '1', NOW - DAY);
    const answer = await press('remind');
    expect(answer).toEqual({ private: true, text: dailyReminderText.stale });
    expect(pendingReminders(container.db, '1')).toEqual([]);
  });

  it('refuses at the reminder cap with the reminders reply', async () => {
    claimDaily(container.db, '2', '1', NOW);
    for (let i = 0; i < reminderLimits.maxPendingPerUser; i++) {
      createReminder(
        container.db,
        {
          userId: '1',
          text: 'x',
          sourceUrl: null,
          target: 'dm',
          guildId: null,
          channelId: null,
          delayMs: HOUR,
          intervalMs: null,
        },
        NOW,
      );
    }
    expect(await press('remind')).toEqual({ private: true, text: remindMessages.cap });
    expect(pendingReminders(container.db, '1')).toHaveLength(reminderLimits.maxPendingPerUser);
  });

  it('refuses another user', async () => {
    claimDaily(container.db, '2', '1', NOW);
    expect((await press('remind', '5')).private).toBe(true);
    expect(pendingReminders(container.db, '5')).toEqual([]);
  });
});

describe('economy button IDs', () => {
  it('encodes the action and owner', () => {
    expect(encodeEconomyButton({ action: 'remind', userId: '42' })).toBe('eco:remind:42');
    expect(decodeEconomyButton('eco:collect:42')).toEqual({ action: 'collect', userId: '42' });
    for (const bad of ['eco:daily:42', 'eco:collect:', 'eco:collect:42:1', 'eco:collect:-1']) {
      expect(decodeEconomyButton(bad)).toBeNull();
    }
  });

  it('round-trips every ID', async () => {
    await fc.assert(
      fc.property(
        fc.constantFrom('collect' as const, 'remind' as const),
        fc.stringMatching(/^[0-9]{1,20}$/),
        (action, userId) => {
          expect(decodeEconomyButton(encodeEconomyButton({ action, userId }))).toEqual({
            action,
            userId,
          });
        },
      ),
    );
  });

  it('only decodes what it would encode', async () => {
    await fc.assert(
      fc.property(
        fc.oneof(
          fc.string(),
          fc.string().map((s) => `eco:collect:${s}`),
          fc.string().map((s) => `eco:${s}:1`),
        ),
        (input) => {
          const id = decodeEconomyButton(input);
          if (id) expect(encodeEconomyButton(id)).toBe(input);
        },
      ),
    );
  });
});
