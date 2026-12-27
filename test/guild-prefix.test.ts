import { container, Events as SapphireEvents } from '@sapphire/framework';
import { ChannelType, Collection, Events } from 'discord.js';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import { remindMessages } from '../src/features/reminders/index.js';
import { setStoredPrefix } from '../src/features/settings/prefix.js';
import { cardText } from './support/card.js';
import { testDatabase } from './support/db.js';
import { testEnv } from './support/env.js';
import { makeMessage, messageGuild } from './support/message.js';

// Sapphire keeps global state, so a second client in the same process loses its built-in
// preconditions. Share one client across the tests in this file.
let client: ReturnType<typeof createClient>;

beforeAll(async () => {
  client = createClient(testEnv);
  await client.stores.load();
});

beforeEach(() => {
  container.db = testDatabase();
  setStoredPrefix(container.db, '2', '!', 1);
});

function guildMessage(content: string, guildId = '2') {
  return makeMessage(client, content, { guild: messageGuild(guildId), guildId });
}

function dmMessage(content: string) {
  return {
    ...guildMessage(content),
    guild: null,
    guildId: null,
    inGuild: () => false,
    channel: {
      id: '4',
      type: ChannelType.DM,
      isDMBased: () => true,
      isThread: () => false,
      isSendable: () => true,
    },
  };
}

type Stub = ReturnType<typeof guildMessage>;

/** Emits the message and waits for its reply. */
async function replyTo(message: Stub): Promise<unknown> {
  client.emit(Events.MessageCreate, message as never);
  await vi.waitFor(() => expect(message.reply).toHaveBeenCalled(), { timeout: 2000 });
  return message.reply.mock.calls[0]?.[0];
}

/** Emits the message and waits until Sapphire decides it is not a command. */
async function notACommand(message: Stub): Promise<void> {
  const seen = vi.fn();
  const listener = (parsed: { id: string }) => {
    if (parsed.id === message.id) seen();
  };
  client.on(SapphireEvents.NonPrefixedMessage, listener);
  try {
    client.emit(Events.MessageCreate, message as never);
    await vi.waitFor(() => expect(seen).toHaveBeenCalled(), { timeout: 2000 });
    expect(message.reply).not.toHaveBeenCalled();
  } finally {
    client.off(SapphireEvents.NonPrefixedMessage, listener);
  }
}

describe('a server prefix', () => {
  it('runs commands with the server prefix, not the default', async () => {
    expect(cardText(await replyTo(guildMessage('!ping')))).toBe('Pinging...');
    await notACommand(guildMessage('?ping'));
  });

  it('leaves other servers on the default', async () => {
    expect(cardText(await replyTo(guildMessage('?ping', '5')))).toBe('Pinging...');
    await notACommand(guildMessage('!ping', '5'));
  });

  it('leaves DMs on the default', async () => {
    expect(cardText(await replyTo(dmMessage('?ping') as never))).toBe('Pinging...');
  });

  it('goes back to the default once cleared', async () => {
    setStoredPrefix(container.db, '2', null, 2);
    expect(cardText(await replyTo(guildMessage('?ping')))).toBe('Pinging...');
    await notACommand(guildMessage('!ping'));
  });

  it('falls back to the default without a database', async () => {
    container.db = undefined as never;
    expect(cardText(await replyTo(guildMessage('?ping')))).toBe('Pinging...');
  });
});

describe('what prefix commands show', () => {
  it('help shows the server prefix', async () => {
    const text = cardText(await replyTo(guildMessage('!help games')));
    expect(text).toContain('!gamba 50');
    expect(text).not.toContain('?gamba');
  });

  it('help in another server shows the default', async () => {
    const text = cardText(await replyTo(guildMessage('?help games', '5')));
    expect(text).toContain('?gamba 50');
  });

  it('reminder usage names the server prefix', async () => {
    expect(cardText(await replyTo(guildMessage('!remind 5m')))).toBe(remindMessages.noText('!'));
  });

  it('moderation usage names the server prefix', async () => {
    expect(cardText(await replyTo(guildMessage('!warn')))).toContain('Usage: `!warn');
  });

  it('image commands read their arguments after the server prefix', async () => {
    expect(cardText(await replyTo(guildMessage('!caption')))).toContain('`!caption <text>`');
    // With text the caption parses, so the command goes on to download the image and the reply is
    // about that failing, not the usage.
    const download = vi.fn(async () => new Response(null, { status: 404 }));
    vi.stubGlobal('fetch', download);
    const image = {
      url: 'https://cdn.discordapp.com/attachments/1/2/cat.png',
      contentType: 'image/png',
    };
    const withText = cardText(
      await replyTo({
        ...guildMessage('!caption hello'),
        attachments: new Collection<string, unknown>([['1', image]]),
      }),
    );
    vi.unstubAllGlobals();
    expect(download).toHaveBeenCalled();
    expect(withText).not.toContain('Usage');
    expect(withText).not.toContain('`!caption <text>`');
  });
});
