import { container } from '@sapphire/framework';
import { Events } from 'discord.js';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import { openDatabase } from '../src/db/index.js';
import { modLogCard } from '../src/features/logs/index.js';
import { pendingReminders } from '../src/features/reminders/index.js';
import { setLogChannel } from '../src/features/settings/store.js';
import { cardText } from './support/card.js';
import { testEnv } from './support/env.js';
import { makeChatInput } from './support/interaction.js';

// Sapphire loads the command with Node's native import, which a Vitest module mock does not
// reach: the log is observed where it ends, the mod log channel's `send`.
let send: ReturnType<typeof vi.fn>;
const logged = () =>
  send.mock.calls.map((call) => JSON.stringify((call as unknown[])[0] as object)).join('\n');

let client: ReturnType<typeof createClient>;

beforeAll(async () => {
  client = createClient(testEnv);
  await client.stores.load();
});

let clock = Date.UTC(2026, 11, 13);
beforeEach(() => {
  container.db = openDatabase(':memory:');
  setLogChannel(container.db, '2', 'mod', '50', 1);
  send = vi.fn(async () => ({}));
  client.channels.cache.set('50', { id: '50', isSendable: () => true, send } as never);
  vi.useFakeTimers({ toFake: ['Date'] });
});

afterEach(() => {
  vi.useRealTimers();
});

function slash(userId: string, options: Record<string, unknown>, inServer: boolean) {
  const base = makeChatInput(client, {
    commandName: 'remind',
    userId,
    subcommand: 'set',
    options,
  });
  if (!inServer) return Object.assign(base, { guildId: null, guild: null });
  const me = { id: '9', isCommunicationDisabled: () => false };
  return Object.assign(base, {
    guild: { id: '2', channels: { cache: new Map() }, members: { me, cache: new Map() } },
    channel: {
      id: '3',
      type: 0,
      isDMBased: () => false,
      isThread: () => false,
      isTextBased: () => true,
      permissionsFor: () => ({ has: () => true }),
    },
    member: { id: userId, isCommunicationDisabled: () => false },
  });
}

async function run(interaction: ReturnType<typeof slash>) {
  clock += 10_000;
  vi.setSystemTime(clock);
  client.emit(Events.InteractionCreate, interaction as never);
  await vi.waitFor(() => expect(interaction.reply).toHaveBeenCalledTimes(1), { timeout: 3000 });
  return (interaction.reply.mock.calls as unknown[][])[0]?.[0];
}

describe('reminder_created log', () => {
  it('logs a channel reminder once, after it is saved', async () => {
    await run(slash('31', { in: '30m', text: 'stretch', where: 'channel' }, true));
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    const text = logged();
    expect(text).toContain('Reminder set');
    expect(text).toContain('<@31>');
    expect(text).toContain('#1');
    expect(text).toContain('<#3>');
    expect(text).toContain('/remind');
    expect(text).toContain('stretch');
    expect(pendingReminders(container.db, '31')).toHaveLength(1);
  });

  it('never logs a DM reminder', async () => {
    await run(slash('32', { in: '30m', text: 'private' }, false));
    expect(pendingReminders(container.db, '32')).toHaveLength(1);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(send).not.toHaveBeenCalled();
  });

  it('keeps the reminder and the reply when the log send fails, without logging the error', async () => {
    send.mockRejectedValue(new Error('boom with secret text'));
    const warn = vi.fn();
    container.logger = { warn, error: vi.fn() } as unknown as typeof container.logger;
    const reply = await run(slash('33', { in: '30m', text: 'stretch', where: 'channel' }, true));
    expect(cardText(reply)).toContain('#1');
    expect(pendingReminders(container.db, '33')).toHaveLength(1);
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(JSON.stringify(warn.mock.calls)).not.toContain('secret');
  });

  it('posts with parse: [] so the text pings nobody', async () => {
    await run(slash('35', { in: '30m', text: '@everyone', where: 'channel' }, true));
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    const payload = (send.mock.calls as unknown[][])[0]?.[0] as { allowedMentions: unknown };
    expect(payload.allowedMentions).toEqual({ parse: [], repliedUser: false });
    expect(logged()).toContain('@everyone');
  });
});

describe('modLogCard reminder_created', () => {
  const event = {
    type: 'reminder_created',
    userId: '31',
    reminderId: 7,
    channelId: '3',
    dueAt: 1_800_000_000_000,
    intervalMs: 3_600_000,
    via: 'menu',
    sourceUrl: 'https://discord.com/channels/2/3/4',
    text: 'ping @everyone and <@&5>',
  } as const;

  it('shows the owner, id, channel, time, repeat, origin and the text', () => {
    const text = JSON.stringify(modLogCard(event, 1000));
    expect(text).toContain('Reminder set');
    expect(text).toContain('<@31>');
    expect(text).toContain('#7');
    expect(text).toContain('<#3>');
    expect(text).toContain('<t:1800000000:f>');
    expect(text).toContain('every 1 hour');
    expect(text).toContain('Remind me');
    expect(text).toContain('https://discord.com/channels/2/3/4');
    expect(text).toContain('ping @everyone and <@&5>');
  });

  it('names slash and prefix origins', () => {
    expect(JSON.stringify(modLogCard({ ...event, via: 'slash' }, 1)).includes('/remind')).toBe(
      true,
    );
    expect(
      JSON.stringify(modLogCard({ ...event, via: 'prefix' }, 1)).includes('remind prefix command'),
    ).toBe(true);
  });
});
