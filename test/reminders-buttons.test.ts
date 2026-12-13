import { container } from '@sapphire/framework';
import { Events, MessageFlags } from 'discord.js';
import { eq } from 'drizzle-orm';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import { openDatabase } from '../src/db/index.js';
import { reminders } from '../src/db/schema.js';
import {
  claimReminder,
  createReminder,
  deliveredCard,
  encodeReminderButton,
  type NewReminder,
  type Reminder,
  reminderLimits,
} from '../src/features/reminders/index.js';
import { testEnv } from './support/env.js';
import { makeButton } from './support/interaction.js';

const NOW = 1_700_000_000_000;
const json = (value: unknown) => JSON.stringify(value);

function input(overrides: Partial<NewReminder> = {}): NewReminder {
  return {
    userId: '1',
    text: 'water the plants',
    sourceUrl: null,
    target: 'dm',
    guildId: null,
    channelId: null,
    delayMs: 60_000,
    intervalMs: null,
    ...overrides,
  };
}

/** Creates a reminder and claims it, so a one-off is delivered. */
function delivered(overrides: Partial<NewReminder> = {}): Reminder {
  const created = createReminder(container.db, input(overrides), NOW - 120_000);
  if (!created.ok) throw new Error('cap');
  const claimed = claimReminder(container.db, created.reminder, NOW);
  if (!claimed) throw new Error('claim');
  return claimed;
}

const row = (id: number) => container.db.select().from(reminders).where(eq(reminders.id, id)).get();

describe('reminder buttons', () => {
  let client: ReturnType<typeof createClient>;

  beforeAll(async () => {
    client = createClient(testEnv);
    await client.stores.load();
  });

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    container.db = openDatabase(':memory:');
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** Presses a button on the delivered card of `source` and waits for the answer. */
  async function press(customId: string, userId = '1', source?: Reminder, guildId?: string | null) {
    const interaction = makeButton(client, { customId, userId, guildId: guildId ?? '2' });
    if (guildId === null) (interaction as { guildId: string | null }).guildId = null;
    if (source) {
      const view = deliveredCard(source, { lateMs: 0, fallback: null, last: false, now: NOW });
      (interaction.message as { components?: unknown }).components = [
        { toJSON: () => view.toJSON() },
      ];
    }
    client.emit(Events.InteractionCreate, interaction as never);
    await vi.waitFor(() =>
      expect(interaction.update.mock.calls.length + interaction.reply.mock.calls.length).toBe(1),
    );
    return interaction;
  }

  const snooze = (id: number, preset: 0 | 1 | 2) =>
    encodeReminderButton({ kind: 'snooze', id, preset });

  it('snoozes the owner delivered one-off and retires the buttons', async () => {
    const source = delivered();
    const interaction = await press(snooze(source.id, 1), '1', source);
    const snoozed = row(source.id);
    expect(snoozed).toMatchObject({ status: 'pending', tries: 0, text: 'water the plants' });
    expect(snoozed?.dueAt).toBeGreaterThanOrEqual(NOW + 3_600_000);
    expect(snoozed?.dueAt).toBeLessThan(NOW + 3_600_000 + 1000);
    expect(snoozed?.nextTryAt).toBe(snoozed?.dueAt);
    const update = interaction.update.mock.calls[0]?.[0] as { flags: number };
    expect(update.flags & MessageFlags.IsComponentsV2).toBeTruthy();
    expect(json(update)).not.toContain('rem:snooze');
    expect(json(update)).toContain('water the plants');
    await vi.waitFor(() => expect(interaction.followUp).toHaveBeenCalledTimes(1));
    const followUp = interaction.followUp.mock.calls[0]?.[0] as { flags: number };
    expect(followUp.flags & MessageFlags.Ephemeral).toBeTruthy();
    expect(json(followUp)).toContain('Snoozed');
  });

  it('refuses another user and leaves the row alone', async () => {
    const source = delivered();
    const before = row(source.id);
    const interaction = await press(snooze(source.id, 0), '9', source);
    expect(interaction.update).not.toHaveBeenCalled();
    const reply = interaction.reply.mock.calls[0]?.[0] as { flags: number };
    expect(reply.flags & MessageFlags.Ephemeral).toBeTruthy();
    expect(json(reply)).toContain('This reminder is not yours');
    expect(row(source.id)).toEqual(before);
  });

  it('says gone for a cancelled row and never touches a newer one', async () => {
    const first = delivered();
    container.db.delete(reminders).where(eq(reminders.id, first.id)).run();
    const second = createReminder(container.db, input({ text: 'other' }), NOW);
    if (!second.ok) throw new Error('cap');
    const before = row(second.reminder.id);
    const interaction = await press(snooze(first.id, 0), '1', first);
    expect(json(interaction.reply.mock.calls[0]?.[0])).toContain('This reminder is gone');
    expect(row(second.reminder.id)).toEqual(before);
  });

  it('gives the cap message at 25 pending', async () => {
    const source = delivered();
    for (let i = 0; i < reminderLimits.maxPendingPerUser; i++) {
      createReminder(container.db, input({ text: `r${i}` }), NOW);
    }
    const interaction = await press(snooze(source.id, 0), '1', source);
    expect(json(interaction.reply.mock.calls[0]?.[0])).toContain('25 pending');
    expect(row(source.id)?.status).toBe('delivered');
  });

  it('does not snooze a pending or recurring reminder', async () => {
    const pending = createReminder(container.db, input(), NOW);
    if (!pending.ok) throw new Error('cap');
    const interaction = await press(snooze(pending.reminder.id, 0));
    expect(json(interaction.reply.mock.calls[0]?.[0])).toContain('cannot be snoozed');
    expect(row(pending.reminder.id)?.dueAt).toBe(pending.reminder.dueAt);
  });

  it('stops a recurring reminder by deleting it', async () => {
    const source = delivered({ intervalMs: 3_600_000 });
    const interaction = await press(
      encodeReminderButton({ kind: 'stop', id: source.id }),
      '1',
      source,
    );
    expect(row(source.id)).toBeUndefined();
    expect(json(interaction.update.mock.calls[0]?.[0])).not.toContain('rem:stop');
    await vi.waitFor(() => expect(interaction.followUp).toHaveBeenCalledTimes(1));
    expect(json(interaction.followUp.mock.calls[0]?.[0])).toContain(`Stopped #${source.id}`);
  });

  /** Presses a button whose card edit fails, optionally after Discord took the acknowledgement. */
  async function pressFailingEdit(customId: string, source: Reminder, acknowledged: boolean) {
    const interaction = makeButton(client, { customId, userId: '1' });
    const view = deliveredCard(source, { lateMs: 0, fallback: null, last: false, now: NOW });
    (interaction.message as { components?: unknown }).components = [
      { toJSON: () => view.toJSON() },
    ];
    interaction.update.mockImplementation(async () => {
      if (acknowledged) interaction.replied = true;
      throw new Error('edit failed');
    });
    client.emit(Events.InteractionCreate, interaction as never);
    await vi.waitFor(() =>
      expect(interaction.reply.mock.calls.length + interaction.followUp.mock.calls.length).toBe(1),
    );
    const [answer] = (acknowledged ? interaction.followUp : interaction.reply).mock.calls[0] as [
      { flags: number },
    ];
    expect(answer.flags & MessageFlags.Ephemeral).toBeTruthy();
    return json(answer);
  }

  it('still says a snooze was saved when the card edit fails', async () => {
    const source = delivered();
    const answer = await pressFailingEdit(snooze(source.id, 0), source, false);
    expect(row(source.id)?.status).toBe('pending');
    expect(answer).toContain(`Snoozed #${source.id}`);
    expect(answer).not.toContain('error');
  });

  it('still says a stop was saved when the card edit fails after the acknowledgement', async () => {
    const source = delivered({ intervalMs: 3_600_000 });
    const answer = await pressFailingEdit(
      encodeReminderButton({ kind: 'stop', id: source.id }),
      source,
      true,
    );
    expect(row(source.id)).toBeUndefined();
    expect(answer).toContain(`Stopped #${source.id}`);
  });

  it('runs in a DM, where there is no server', async () => {
    const source = delivered();
    const interaction = await press(snooze(source.id, 2), '1', source, null);
    expect(interaction.update).toHaveBeenCalledTimes(1);
    expect(row(source.id)?.dueAt).toBeGreaterThanOrEqual(NOW + 86_400_000);
    expect(row(source.id)?.status).toBe('pending');
  });

  it('ignores custom IDs it cannot decode', async () => {
    const interaction = makeButton(client, { customId: 'rem:snooze:1:9', userId: '1' });
    client.emit(Events.InteractionCreate, interaction as never);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(interaction.update).not.toHaveBeenCalled();
    expect(interaction.reply).not.toHaveBeenCalled();
  });
});

describe('deliveredCard buttons', () => {
  const opts = { lateMs: 0, fallback: null, last: false, now: NOW } as const;
  const base: Reminder = {
    id: 3,
    userId: '1',
    text: 't',
    sourceUrl: null,
    target: 'dm',
    guildId: null,
    channelId: null,
    dueAt: NOW,
    nextTryAt: null,
    intervalMs: null,
    status: 'delivered',
    tries: 0,
    createdAt: NOW,
    firedAt: NOW,
  };

  it('gives a one-off three snoozes, a recurring one Stop, and a last card none', () => {
    const oneOff = json(deliveredCard(base, opts).toJSON());
    for (const label of ['Snooze 10m', 'Snooze 1h', 'Snooze 1d']) expect(oneOff).toContain(label);
    expect(oneOff).toContain('rem:snooze:3:2');
    const recurring = json(deliveredCard({ ...base, intervalMs: 3_600_000 }, opts).toJSON());
    expect(recurring).toContain('rem:stop:3');
    expect(recurring).not.toContain('rem:snooze');
    const last = json(
      deliveredCard({ ...base, intervalMs: 3_600_000 }, { ...opts, last: true }).toJSON(),
    );
    expect(last).not.toContain('rem:');
  });
});
