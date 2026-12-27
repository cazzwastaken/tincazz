import { container } from '@sapphire/framework';
import { PermissionFlagsBits, PermissionsBitField, RESTJSONErrorCodes } from 'discord.js';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDatabase } from '../src/db/index.js';
import { reminders } from '../src/db/schema.js';
import {
  claimReminder,
  createReminder,
  deliveredCard,
  deliverReminder,
  type NewReminder,
  type Reminder,
  reminderLimits,
  startReminderTimer,
} from '../src/features/reminders/index.js';
import { cardReply } from '../src/features/ui/index.js';
import { apiError } from './support/moderation.js';

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;
const start = 1_000 * day;
const ownerId = '7';
const guildId = '1';
const channelId = '2';
const { ViewChannel, SendMessages, SendMessagesInThreads } = PermissionFlagsBits;
const canPost = ViewChannel | SendMessages | SendMessagesInThreads;

function member(id: string, bits = canPost, timedOut = false) {
  return { id, bits, isCommunicationDisabled: () => timedOut };
}

type Stub = ReturnType<typeof stubClient>;

function stubClient() {
  const dmSend = vi.fn(async (_payload: unknown) => ({}));
  const channelSend = vi.fn(async (_payload: unknown) => ({}));
  const me = member('100');
  let owner: ReturnType<typeof member> | null = member(ownerId);
  const fetchMember = vi.fn(async (_id: string) => {
    if (!owner) throw apiError(RESTJSONErrorCodes.UnknownMember, 404);
    return owner;
  });
  const guild = { id: guildId, available: true, members: { me, fetch: fetchMember } };
  const channel = {
    id: channelId,
    guildId,
    guild,
    archived: false,
    isThread: () => false,
    isDMBased: () => false,
    isSendable: () => true,
    permissionsFor: (who: { bits: bigint }) => new PermissionsBitField(who.bits),
    send: channelSend,
  };
  const createDM = vi.fn(async (_id: string) => ({ send: dmSend }));
  const client = {
    users: { createDM },
    guilds: { cache: new Map([[guildId, guild]]) },
    channels: { cache: new Map<string, unknown>([[channelId, channel]]) },
  };
  return {
    client,
    dmSend,
    channelSend,
    createDM,
    fetchMember,
    guild,
    channel,
    me,
    setOwner(next: ReturnType<typeof member> | null) {
      owner = next;
    },
  };
}

const dm = (overrides: Partial<NewReminder> = {}): NewReminder => ({
  userId: ownerId,
  text: 'stretch',
  sourceUrl: null,
  target: 'dm',
  guildId: null,
  channelId: null,
  delayMs: minute,
  intervalMs: null,
  ...overrides,
});

const inChannel = (overrides: Partial<NewReminder> = {}) =>
  dm({ target: 'channel', guildId, channelId, ...overrides });

function create(input: NewReminder, at = Date.now()): Reminder {
  const result = createReminder(container.db, input, at);
  if (!result.ok) throw new Error('expected a reminder');
  return result.reminder;
}

const row = (id: number) => container.db.select().from(reminders).where(eq(reminders.id, id)).get();

/** All text of the first card in a payload. */
function cardText(payload: unknown): string {
  return JSON.stringify(
    (payload as { components: { toJSON(): unknown }[] }).components[0]?.toJSON(),
  );
}

let stub: Stub;
let warn: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.setSystemTime(start);
  container.db = openDatabase(':memory:');
  warn = vi.fn();
  container.logger = { warn, info: vi.fn(), error: vi.fn(), debug: vi.fn() } as never;
  stub = stubClient();
});

afterEach(() => {
  container.reminderTimer?.stop();
  vi.useRealTimers();
});

describe('reminder timer', () => {
  it('sends a due DM reminder once and marks it delivered', async () => {
    const reminder = create(dm());
    startReminderTimer(stub.client as never);
    await vi.advanceTimersByTimeAsync(minute);
    expect(stub.createDM).toHaveBeenCalledWith(ownerId);
    expect(stub.dmSend).toHaveBeenCalledTimes(1);
    // DMs keep the client's mention default.
    expect(stub.dmSend.mock.calls[0]?.[0]).not.toHaveProperty('allowedMentions');
    expect(row(reminder.id)).toMatchObject({ status: 'delivered', firedAt: start + minute });
    await vi.advanceTimersByTimeAsync(2 * hour);
    expect(stub.dmSend).toHaveBeenCalledTimes(1);
  });

  it('pings only the owner in a channel', async () => {
    const reminder = create(inChannel({ text: '@everyone <@&5> <@7> <@9>' }));
    startReminderTimer(stub.client as never);
    await vi.advanceTimersByTimeAsync(minute);
    expect(stub.dmSend).not.toHaveBeenCalled();
    expect(stub.channelSend).toHaveBeenCalledTimes(1);
    const payload = stub.channelSend.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(payload.allowedMentions).toEqual({ users: [ownerId] });
    expect(payload.flags).toBe(cardReply(deliveredCard(reminder, opts())).flags);
    expect(cardText(payload)).toContain('@everyone <@&5> <@7> <@9>');
    expect(row(reminder.id)?.status).toBe('delivered');
  });

  it('DMs a timed-out owner with a fallback line', async () => {
    stub.setOwner(member(ownerId, canPost, true));
    const reminder = create(inChannel());
    startReminderTimer(stub.client as never);
    await vi.advanceTimersByTimeAsync(minute);
    expect(stub.channelSend).not.toHaveBeenCalled();
    expect(stub.dmSend).toHaveBeenCalledTimes(1);
    expect(cardText(stub.dmSend.mock.calls[0]?.[0])).toMatch(/not posted in the channel/i);
    expect(stub.dmSend.mock.calls[0]?.[0]).not.toHaveProperty('allowedMentions');
    expect(row(reminder.id)?.status).toBe('delivered');
  });

  it('stops a recurring reminder after its DM fallback', async () => {
    stub.setOwner(member(ownerId, canPost, true));
    const reminder = create(inChannel({ intervalMs: hour }));
    const now = reminder.dueAt;
    const claimed = claimReminder(container.db, reminder, now);
    expect(claimed).not.toBeNull();
    await expect(
      deliverReminder(stub.client as never, claimed as Reminder, reminder.dueAt, now),
    ).resolves.toBe('sent-last');
    expect(cardText(stub.dmSend.mock.calls[0]?.[0])).toMatch(/stopped/i);

    const other = create(inChannel({ intervalMs: hour }));
    startReminderTimer(stub.client as never);
    await vi.advanceTimersByTimeAsync(minute);
    expect(row(other.id)).toMatchObject({ status: 'failed', nextTryAt: null });
    expect(stub.dmSend).toHaveBeenCalledTimes(2);
    // The first row was only claimed above: its next occurrence stops it the same way, for good.
    await vi.advanceTimersByTimeAsync(hour);
    expect(row(reminder.id)).toMatchObject({ status: 'failed', nextTryAt: null });
    await vi.advanceTimersByTimeAsync(3 * hour);
    expect(stub.dmSend).toHaveBeenCalledTimes(3);
  });

  it('falls back to DM when the owner left or the bot cannot post', async () => {
    stub.setOwner(null);
    create(inChannel());
    startReminderTimer(stub.client as never);
    await vi.advanceTimersByTimeAsync(minute);
    expect(stub.dmSend).toHaveBeenCalledTimes(1);

    stub.setOwner(member(ownerId));
    stub.me.bits = ViewChannel;
    create(inChannel());
    await vi.advanceTimersByTimeAsync(minute);
    expect(stub.channelSend).not.toHaveBeenCalled();
    expect(stub.dmSend).toHaveBeenCalledTimes(2);
    expect(cardText(stub.dmSend.mock.calls[1]?.[0])).toMatch(/Tincazz/);
  });

  it('falls back to DM for an uncached channel or an archived thread', async () => {
    stub.client.channels.cache.delete(channelId);
    create(inChannel());
    startReminderTimer(stub.client as never);
    await vi.advanceTimersByTimeAsync(minute);
    expect(stub.dmSend).toHaveBeenCalledTimes(1);

    stub.client.channels.cache.set(channelId, {
      ...stub.channel,
      isThread: () => true,
      archived: true,
    });
    create(inChannel());
    await vi.advanceTimersByTimeAsync(minute);
    expect(stub.channelSend).not.toHaveBeenCalled();
    expect(stub.dmSend).toHaveBeenCalledTimes(2);
  });

  it('retries while the server is unavailable instead of calling the channel gone', async () => {
    stub.guild.available = false;
    stub.client.channels.cache.delete(channelId);
    const reminder = create(inChannel());
    startReminderTimer(stub.client as never);
    await vi.advanceTimersByTimeAsync(minute);
    expect(stub.dmSend).not.toHaveBeenCalled();
    expect(stub.channelSend).not.toHaveBeenCalled();
    expect(row(reminder.id)).toMatchObject({ status: 'pending', tries: 1, dueAt: reminder.dueAt });
  });

  it('falls back to DM after a terminal channel send error', async () => {
    stub.channelSend.mockRejectedValueOnce(apiError(RESTJSONErrorCodes.MissingPermissions, 403));
    const reminder = create(inChannel());
    startReminderTimer(stub.client as never);
    await vi.advanceTimersByTimeAsync(minute);
    expect(stub.dmSend).toHaveBeenCalledTimes(1);
    expect(row(reminder.id)?.status).toBe('delivered');
  });

  it('retries when the member fetch fails transiently', async () => {
    stub.fetchMember.mockRejectedValueOnce(new Error('network'));
    const reminder = create(inChannel());
    startReminderTimer(stub.client as never);
    await vi.advanceTimersByTimeAsync(minute);
    expect(stub.dmSend).not.toHaveBeenCalled();
    expect(row(reminder.id)).toMatchObject({ status: 'pending', tries: 1 });
    await vi.advanceTimersByTimeAsync(reminderLimits.retryMs);
    expect(stub.channelSend).toHaveBeenCalledTimes(1);
    expect(row(reminder.id)?.status).toBe('delivered');
  });

  it('fails a reminder whose owner closed DMs', async () => {
    stub.dmSend.mockRejectedValue(apiError(RESTJSONErrorCodes.CannotSendMessagesToThisUser, 403));
    const reminder = create(dm());
    startReminderTimer(stub.client as never);
    await vi.advanceTimersByTimeAsync(minute);
    expect(row(reminder.id)).toMatchObject({ status: 'failed', nextTryAt: null });
    expect(warn).toHaveBeenCalled();
    for (const [message] of warn.mock.calls) expect(String(message)).not.toContain('stretch');
  });

  it('retries a server error with due_at unchanged', async () => {
    stub.dmSend.mockRejectedValueOnce(apiError(0 as RESTJSONErrorCodes, 500));
    const reminder = create(dm());
    startReminderTimer(stub.client as never);
    await vi.advanceTimersByTimeAsync(minute);
    expect(row(reminder.id)).toMatchObject({
      status: 'pending',
      dueAt: reminder.dueAt,
      tries: 1,
      nextTryAt: start + minute + reminderLimits.retryMs,
    });
    await vi.advanceTimersByTimeAsync(reminderLimits.retryMs);
    expect(stub.dmSend).toHaveBeenCalledTimes(2);
    expect(row(reminder.id)?.status).toBe('delivered');
  });

  describe('nonces', () => {
    /** The nonce of a send, which Discord must enforce and takes up to 25 characters of. */
    function nonceOf(send: ReturnType<typeof vi.fn>, call: number) {
      const payload = send.mock.calls[call]?.[0] as { nonce: string; enforceNonce: boolean };
      expect(payload.enforceNonce).toBe(true);
      expect(payload.nonce.length).toBeLessThanOrEqual(25);
      return payload.nonce;
    }

    it.each(['dm', 'channel'] as const)(
      'are the same for a retry and new for the next occurrence (%s)',
      async (target) => {
        const send = target === 'dm' ? stub.dmSend : stub.channelSend;
        send.mockRejectedValueOnce(apiError(0 as RESTJSONErrorCodes, 500));
        const input = { delayMs: hour, intervalMs: hour };
        create(target === 'dm' ? dm(input) : inChannel(input));
        startReminderTimer(stub.client as never);
        await vi.advanceTimersByTimeAsync(hour + reminderLimits.retryMs);
        expect(send).toHaveBeenCalledTimes(2);
        expect(nonceOf(send, 1)).toBe(nonceOf(send, 0));
        await vi.advanceTimersByTimeAsync(hour);
        expect(send).toHaveBeenCalledTimes(3);
        expect(nonceOf(send, 2)).not.toBe(nonceOf(send, 0));
      },
    );

    it('differ between reminders due at once, and for the DM a channel falls back to', async () => {
      stub.channelSend.mockRejectedValueOnce(apiError(RESTJSONErrorCodes.MissingPermissions, 403));
      create(inChannel());
      create(dm());
      startReminderTimer(stub.client as never);
      await vi.advanceTimersByTimeAsync(2 * minute);
      const nonces = [
        nonceOf(stub.channelSend, 0),
        nonceOf(stub.dmSend, 0),
        nonceOf(stub.dmSend, 1),
      ];
      expect(new Set(nonces).size).toBe(3);
    });
  });

  it('sends a recurring reminder missed for days once, late, and moves it to the future', async () => {
    const reminder = create(dm({ delayMs: hour, intervalMs: hour }), start - 3 * day);
    startReminderTimer(stub.client as never);
    await vi.advanceTimersByTimeAsync(0);
    expect(stub.dmSend).toHaveBeenCalledTimes(1);
    expect(cardText(stub.dmSend.mock.calls[0]?.[0])).toContain('Late by');
    const after = row(reminder.id) as Reminder;
    expect(after.status).toBe('pending');
    expect(after.dueAt).toBeGreaterThan(start);
    expect(after.dueAt).toBe(start + hour);
    await vi.advanceTimersByTimeAsync(minute);
    expect(stub.dmSend).toHaveBeenCalledTimes(1);
  });

  it('retries a failed wake on time however often it is re-armed', async () => {
    create(dm());
    const real = container.db;
    let broken = true;
    // The claim's write fails, outside a send's try, so the whole wake fails.
    container.db = new Proxy(real, {
      get(target, prop) {
        if (prop === 'update' && broken) {
          return () => {
            throw new Error('database is locked');
          };
        }
        const value = Reflect.get(target, prop, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    startReminderTimer(stub.client as never);
    await vi.advanceTimersByTimeAsync(minute);
    expect(warn).toHaveBeenCalledWith('Delivering reminders failed');
    broken = false;
    // Steady traffic: something re-arms the timer every 20 seconds.
    for (let i = 0; i < 3; i++) {
      await vi.advanceTimersByTimeAsync(20_000);
      // Not before the retry wait, measured from the failure.
      if (i < 2) expect(stub.dmSend).not.toHaveBeenCalled();
      container.reminderTimer?.rearm();
    }
    expect(stub.dmSend).toHaveBeenCalledTimes(1);
    container.db = real;
  });

  it('wakes for a reminder created while it sleeps', async () => {
    startReminderTimer(stub.client as never);
    await vi.advanceTimersByTimeAsync(minute);
    create(dm({ delayMs: 2_000 }));
    await vi.advanceTimersByTimeAsync(2_000);
    expect(stub.dmSend).toHaveBeenCalledTimes(1);
  });
});

describe('deliveredCard', () => {
  it('shows the owner, text, link, created time and repeat', () => {
    const reminder = create(
      dm({ sourceUrl: 'https://discord.com/channels/1/2/3', intervalMs: 2 * hour }),
    );
    const text = JSON.stringify(deliveredCard(reminder, opts()).toJSON());
    expect(text).toContain(`<@${ownerId}>`);
    expect(text).toContain('stretch');
    expect(text).toContain('https://discord.com/channels/1/2/3');
    expect(text).toContain(`<t:${Math.floor(start / 1000)}:R>`);
    expect(text).toContain('2 hours');
    expect(text).not.toContain('Late by');
  });

  it('rounds the late time to minutes', () => {
    const reminder = create(dm());
    const text = JSON.stringify(
      deliveredCard(reminder, opts({ lateMs: 90 * minute + 17_000 })).toJSON(),
    );
    expect(text).toContain('Late by 90 minutes');
  });
});

function opts(overrides: Partial<Parameters<typeof deliveredCard>[1]> = {}) {
  return { lateMs: 0, fallback: null, last: false, now: Date.now(), ...overrides };
}
