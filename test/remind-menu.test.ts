import { container } from '@sapphire/framework';
import { ApplicationCommandType, Events, MessageFlags } from 'discord.js';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import { openDatabase } from '../src/db/index.js';
import { reminders } from '../src/db/schema.js';
import {
  decodeReminderModalId,
  encodeReminderModalId,
  pendingReminders,
  reminderLimits,
  remindMessages,
} from '../src/features/reminders/index.js';
import { setLogChannel } from '../src/features/settings/store.js';
import { cardText } from './support/card.js';
import { testEnv } from './support/env.js';
import { makeChatInput, makeUser } from './support/interaction.js';

const channelId = '300000000000000003';
const messageId = '400000000000000004';
const guildId = '200000000000000002';

let client: ReturnType<typeof createClient>;

beforeAll(async () => {
  client = createClient(testEnv);
  await client.stores.load();
  // Registration normally runs on ready and maps the context menu names to their commands.
  const commands = client.stores.get('commands');
  const remind = commands.get('remind');
  if (!remind?.registerApplicationCommands) throw new Error('remind not loaded');
  await remind.registerApplicationCommands(remind.applicationCommandRegistry);
  for (const name of remind.applicationCommandRegistry.contextMenuCommands) {
    commands.aliases.set(name, remind);
  }
});

beforeEach(() => {
  container.db = openDatabase(':memory:');
  contentRead = false;
});

afterEach(() => {
  vi.restoreAllMocks();
});

const allowed = () => ({ has: () => true });
const denied = () => ({ has: () => false });
/** The bot (member 9) can post, the owner cannot. */
const ownerDenied = (member: { id: string }) => ({ has: () => member.id === '9' });

type Permissions = (member: { id: string }) => { has: () => boolean };

function channelStub(permissionsFor: Permissions = allowed) {
  return {
    id: channelId,
    type: 0,
    isDMBased: () => false,
    isThread: () => false,
    isTextBased: () => true,
    permissionsFor,
  };
}

const memberStub = (id: string) => ({ id, isCommunicationDisabled: () => false });

type Where = 'dm' | 'no-bot' | 'server';

/** Where an interaction happens: a DM, a server without the bot, or one with it. */
function place(where: Where, userId: string, permissionsFor: Permissions = allowed) {
  if (where === 'dm') return { guildId: null, guild: null, channel: null };
  if (where === 'no-bot') return { guildId, guild: null, channel: null };
  return {
    guildId,
    guild: {
      id: guildId,
      channels: { cache: new Map() },
      members: { me: memberStub('9'), cache: new Map(), fetch: async () => null },
    },
    channel: channelStub(permissionsFor),
    member: memberStub(userId),
  };
}

/** Set when the menu reads the target message's content, which it must never do. */
let contentRead = false;

/** The target message: the menu stores only a link to it, never its content. */
function secretMessage() {
  return {
    id: messageId,
    channelId,
    get content(): string {
      contentRead = true;
      return 'secret';
    },
  };
}

/** Right-click a message > Apps > Remind me. */
async function openMenu(userId: string, where: Where) {
  const showModal = vi.fn(async (_modal: unknown) => undefined);
  const interaction = Object.assign(makeChatInput(client, { commandName: 'Remind me', userId }), {
    ...place(where, userId),
    channelId,
    isChatInputCommand: () => false,
    isContextMenuCommand: () => true,
    isMessageContextMenuCommand: () => true,
    isUserContextMenuCommand: () => false,
    commandType: ApplicationCommandType.Message,
    targetId: messageId,
    targetMessage: secretMessage(),
    showModal,
  });
  client.emit(Events.InteractionCreate, interaction as never);
  await vi.waitFor(() => expect(showModal).toHaveBeenCalled(), { timeout: 3000 });
  const [modal] = showModal.mock.calls[0] as unknown as [
    { toJSON: () => { custom_id: string; components: unknown[] } },
  ];
  return { interaction, json: modal.toJSON() };
}

/** Submits the Remind me modal with the given fields. */
async function submit(
  userId: string,
  where: Where,
  customId: string,
  fields: { when: string; note?: string },
  permissionsFor: Permissions = allowed,
) {
  const interaction = {
    isChatInputCommand: () => false,
    isContextMenuCommand: () => false,
    isAutocomplete: () => false,
    isMessageComponent: () => false,
    isButton: () => false,
    isAnySelectMenu: () => false,
    isStringSelectMenu: () => false,
    isModalSubmit: () => true,
    isRepliable: () => true,
    customId,
    client,
    channelId,
    user: makeUser(userId),
    replied: false,
    deferred: false,
    inCachedGuild: () => where === 'server',
    ...place(where, userId, permissionsFor),
    fields: {
      // Like discord.js: a field the submit left out throws.
      getTextInputValue: (id: string) => {
        const value = id === 'when' || id === 'note' ? fields[id] : undefined;
        if (value === undefined) throw new Error(`unknown field ${id}`);
        return value;
      },
    },
    reply: vi.fn(async (_options: unknown) => undefined),
  };
  client.emit(Events.InteractionCreate, interaction as never);
  await vi.waitFor(() => expect(interaction.reply).toHaveBeenCalledTimes(1), { timeout: 3000 });
  const payload = interaction.reply.mock.calls[0]?.[0] as { flags?: number };
  expect((payload.flags ?? 0) & MessageFlags.Ephemeral).toBe(MessageFlags.Ephemeral);
  return payload;
}

const allRows = () => container.db.select().from(reminders).all();
const modalId = encodeReminderModalId(channelId, messageId);

describe('the Remind me message menu', () => {
  it('opens a modal naming the message, without deferring or reading it', async () => {
    const { interaction, json } = await openMenu('1', 'server');
    expect(decodeReminderModalId(json.custom_id)).toEqual({ channelId, messageId });
    const fields = JSON.stringify(json.components);
    expect(fields).toContain('"custom_id":"when"');
    expect(fields).toContain('"custom_id":"note"');
    expect(fields).toContain('"max_length":40');
    expect(fields).toContain(`"max_length":${reminderLimits.maxTextLength}`);
    expect(interaction.deferReply).not.toHaveBeenCalled();
    expect(interaction.reply).not.toHaveBeenCalled();
  });

  it('opens the modal in a DM too', async () => {
    const { json } = await openMenu('2', 'dm');
    expect(decodeReminderModalId(json.custom_id)).toEqual({ channelId, messageId });
  });
});

describe('the Remind me modal', () => {
  it('stores a channel reminder with the jump link and no text in a server with the bot', async () => {
    const { json } = await openMenu('11', 'server');
    const reply = await submit('11', 'server', json.custom_id, { when: '2h', note: '' });
    expect(cardText(reply)).toContain('#1');
    const [row] = pendingReminders(container.db, '11');
    expect(row).toMatchObject({
      target: 'channel',
      guildId,
      channelId,
      text: '',
      sourceUrl: `https://discord.com/channels/${guildId}/${channelId}/${messageId}`,
    });
    expect((row?.dueAt ?? 0) - (row?.createdAt ?? 0)).toBe(2 * 3_600_000);
  });

  it('stores a DM reminder with an @me link in a DM', async () => {
    await submit('12', 'dm', modalId, { when: '2h', note: '  call back  ' });
    expect(pendingReminders(container.db, '12')[0]).toMatchObject({
      target: 'dm',
      guildId: null,
      channelId: null,
      text: 'call back',
      sourceUrl: `https://discord.com/channels/@me/${channelId}/${messageId}`,
    });
  });

  it('stores a DM reminder in a server without the bot, linking the message there', async () => {
    await submit('13', 'no-bot', modalId, { when: '1h', note: '' });
    expect(pendingReminders(container.db, '13')[0]).toMatchObject({
      target: 'dm',
      guildId: null,
      channelId: null,
      sourceUrl: `https://discord.com/channels/${guildId}/${channelId}/${messageId}`,
    });
  });

  it('refuses a bad time privately and stores nothing', async () => {
    const reply = await submit('14', 'server', modalId, { when: 'soon', note: 'x' });
    expect(cardText(reply)).toBe(remindMessages.badDelay);
    expect(allRows()).toEqual([]);
  });

  it('refuses a note over the limit', async () => {
    const note = 'n'.repeat(reminderLimits.maxTextLength + 1);
    const reply = await submit('15', 'dm', modalId, { when: '1h', note });
    expect(cardText(reply)).toBe(remindMessages.textTooLong);
    expect(allRows()).toEqual([]);
  });

  it.each([
    ['the bot', denied, remindMessages.menuBotCannotPost],
    ['the owner', ownerDenied, remindMessages.menuYouCannotPost],
  ])(
    'sends it by DM when %s cannot post in the channel, and says so',
    async (_who, permissions, line) => {
      const reply = await submit('16', 'server', modalId, { when: '1h', note: '' }, permissions);
      const text = cardText(reply);
      expect(text).toContain('#1');
      expect(text).toContain(line);
      expect(pendingReminders(container.db, '16')[0]).toMatchObject({
        target: 'dm',
        guildId: null,
        channelId: null,
        sourceUrl: `https://discord.com/channels/${guildId}/${channelId}/${messageId}`,
      });
    },
  );

  it('takes a submit that leaves the unfilled note out', async () => {
    await submit('19', 'dm', modalId, { when: '1h' });
    expect(pendingReminders(container.db, '19')[0]).toMatchObject({ text: '' });
  });

  it('ignores a modal ID naming another channel than the one it is submitted in', async () => {
    const reply = vi.fn(async (_options: unknown) => undefined);
    client.emit(Events.InteractionCreate, {
      isChatInputCommand: () => false,
      isContextMenuCommand: () => false,
      isAutocomplete: () => false,
      isMessageComponent: () => false,
      isModalSubmit: () => true,
      customId: encodeReminderModalId('500000000000000005', messageId),
      client,
      channelId,
      user: makeUser('20'),
      ...place('dm', '20'),
      fields: { getTextInputValue: () => '1h' },
      reply,
    } as never);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(reply).not.toHaveBeenCalled();
    expect(allRows()).toEqual([]);
  });

  it('logs a channel reminder to the mod log as set from Remind me, with the link', async () => {
    setLogChannel(container.db, guildId, 'mod', '50', 1);
    const send = vi.fn(async (_payload: unknown) => ({}));
    client.channels.cache.set('50', { id: '50', isSendable: () => true, send } as never);
    try {
      await submit('21', 'server', modalId, { when: '1h', note: 'look again' });
      await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
      const logged = JSON.stringify(send.mock.calls[0]?.[0]);
      expect(logged).toContain('Remind me');
      expect(logged).toContain(`https://discord.com/channels/${guildId}/${channelId}/${messageId}`);
      expect(logged).toContain('look again');
    } finally {
      client.channels.cache.delete('50');
    }
  });

  it('logs a channel reminder set without a note', async () => {
    setLogChannel(container.db, guildId, 'mod', '50', 1);
    const send = vi.fn(async (_payload: unknown) => ({}));
    client.channels.cache.set('50', { id: '50', isSendable: () => true, send } as never);
    try {
      await submit('23', 'server', modalId, { when: '1h', note: '' });
      await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
      const logged = JSON.stringify(send.mock.calls[0]?.[0]);
      expect(logged).toContain('Remind me');
      expect(logged).toContain('no note');
    } finally {
      client.channels.cache.delete('50');
    }
  });

  it('does not log a reminder that fell back to DM', async () => {
    setLogChannel(container.db, guildId, 'mod', '50', 1);
    const send = vi.fn(async (_payload: unknown) => ({}));
    client.channels.cache.set('50', { id: '50', isSendable: () => true, send } as never);
    try {
      await submit('22', 'server', modalId, { when: '1h', note: '' }, denied);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(send).not.toHaveBeenCalled();
    } finally {
      client.channels.cache.delete('50');
    }
  });

  it('ignores a modal ID it cannot decode', async () => {
    const reply = vi.fn(async (_options: unknown) => undefined);
    client.emit(Events.InteractionCreate, {
      isChatInputCommand: () => false,
      isContextMenuCommand: () => false,
      isAutocomplete: () => false,
      isMessageComponent: () => false,
      isModalSubmit: () => true,
      customId: 'rem:modal:3:4',
      client,
      user: makeUser('17'),
      ...place('dm', '17'),
      fields: { getTextInputValue: () => '1h' },
      reply,
    } as never);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(reply).not.toHaveBeenCalled();
    expect(allRows()).toEqual([]);
  });

  it('never stores the message content', async () => {
    const { json } = await openMenu('18', 'server');
    await submit('18', 'server', json.custom_id, { when: '1h', note: '' });
    const [row] = allRows();
    expect(row).toBeDefined();
    for (const value of Object.values(row ?? {})) {
      expect(String(value)).not.toContain('secret');
    }
    expect(JSON.stringify(json)).not.toContain('secret');
    expect(contentRead).toBe(false);
  });
});
