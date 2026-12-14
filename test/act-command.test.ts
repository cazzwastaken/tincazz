import { container } from '@sapphire/framework';
import { Events, SlashCommandBuilder } from 'discord.js';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import { openDatabase } from '../src/db/index.js';
import { createAiChatDeps } from '../src/features/ai-chat/deps.js';
import { setAiChatEnabled } from '../src/features/ai-chat/index.js';
import { messages } from '../src/features/imaging/index.js';
import { actionNames, actUsage } from '../src/features/social/index.js';
import { cardText } from './support/card.js';
import { testEnv } from './support/env.js';
import {
  cdn,
  fetchedUrls,
  freshUser,
  replyOf,
  sentGif,
  socialInteraction,
  socialMessage,
  type socialUser,
  stubAvatarFetch,
  stubUserFetch,
} from './support/social.js';

let client: ReturnType<typeof createClient>;
let alice: ReturnType<typeof socialUser>;
let bob: ReturnType<typeof socialUser>;
const avatar = (u: { id: string }) => `${cdn}/avatars/${u.id}/a.png`;

beforeAll(async () => {
  client = createClient(testEnv);
  await client.stores.load();
});

beforeEach(() => {
  vi.spyOn(client.channels, 'fetch').mockResolvedValue({
    type: 0,
    isDMBased: () => false,
    isThread: () => false,
  } as never);
  stubUserFetch(client);
  alice = freshUser('Alice');
  bob = freshUser('Bob');
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('/act', () => {
  it('plays the subcommand action on the chosen user', async () => {
    const fetchMock = await stubAvatarFetch();
    const slash = socialInteraction(client, 'act', alice, {
      subcommand: 'hug',
      options: { user: bob },
    });
    client.emit(Events.InteractionCreate, slash as never);
    await vi.waitFor(() => expect(slash.editReply).toHaveBeenCalled(), { timeout: 8000 });
    const sent = slash.editReply.mock.calls[0]?.[0] as { content: string };
    expect(sent.content).toBe('🤗 **Alice** hugs **Bob**');
    const meta = await sentGif(sent, 'hug.gif');
    expect([meta.width, meta.pageHeight]).toEqual([360, 220]);
    expect(fetchedUrls(fetchMock)).toEqual([avatar(alice), avatar(bob)]);
  });

  it('registers one subcommand per action', () => {
    const act = client.stores.get('commands').get('act');
    let json: { options?: { name: string }[] } = {};
    act?.registerApplicationCommands?.({
      registerChatInputCommand: (build: (b: unknown) => { toJSON(): typeof json }) => {
        json = build(new SlashCommandBuilder()).toJSON();
      },
    } as never);
    expect(json.options?.map((o) => o.name)).toEqual(expect.arrayContaining([...actionNames]));
  });
});

describe('prefix actions', () => {
  it('an action alias acts on a mentioned user', async () => {
    await stubAvatarFetch();
    const reply = await replyOf(client, socialMessage(client, `?bonk <@${bob.id}>`, alice));
    expect(reply.content).toBe('🔨 **Alice** bonks **Bob**');
    await sentGif(reply, 'bonk.gif');
  });

  it('?act takes the action as its first word', async () => {
    await stubAvatarFetch();
    const reply = await replyOf(client, socialMessage(client, `?act poke ${bob.id}`, alice));
    expect(reply.content).toBe('👉 **Alice** pokes **Bob**');
  });

  it('a reply acts on the replied-to author', async () => {
    const fetchMock = await stubAvatarFetch();
    const replied = socialMessage(client, 'hi', bob);
    const reply = await replyOf(
      client,
      socialMessage(client, '?slap', alice, { replyTo: replied }),
    );
    expect(reply.content).toBe('🖐️ **Alice** slaps **Bob**');
    expect(fetchedUrls(fetchMock)).toEqual([avatar(alice), avatar(bob)]);
  });

  it('a rough action on yourself draws you twice and downloads you once', async () => {
    const fetchMock = await stubAvatarFetch();
    const reply = await replyOf(client, socialMessage(client, `?bite <@${alice.id}>`, alice));
    expect(reply.content).toBe('😬 **Alice** bites themselves. Are you okay?');
    expect(fetchedUrls(fetchMock)).toEqual([avatar(alice)]);
  });

  it('shows the usage with no target or an unknown action, without fetching', async () => {
    const fetchMock = await stubAvatarFetch();
    for (const content of ['?hug', '?act', '?act pat', `?hug ${bob.id} ${bob.id}`]) {
      const reply = await replyOf(client, socialMessage(client, content, freshUser('Dee')));
      expect(cardText(reply as never), content).toBe(actUsage('?'));
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('says so for a user it cannot find', async () => {
    await stubAvatarFetch();
    const reply = await replyOf(client, socialMessage(client, '?hug 100000000000000077', alice));
    expect(cardText(reply as never)).toContain(messages.userNotFound);
  });

  it('?pat is petpet', () => {
    expect(client.stores.get('commands').aliases.get('pat')?.name).toBe('petpet');
  });
});

describe('mentions', () => {
  const botId = '123456789012345678';

  it('"@bot hug ..." is left to AI chat where it answers, and every action yields', async () => {
    const fetchMock = await stubAvatarFetch();
    const previous = { id: client.id, aiChat: container.aiChat, db: container.db };
    client.id = botId;
    container.db = openDatabase(':memory:');
    container.aiChat = {} as never;
    setAiChatEnabled(container.db, '2', true, 1);
    try {
      const act = client.stores.get('commands').get('act');
      if (!act?.messageRun) throw new Error('act command not loaded');
      const run = vi.spyOn(act, 'messageRun');
      const message = socialMessage(client, `<@${botId}> hug or handshake, what is polite?`, alice);
      client.emit(Events.MessageCreate, message as never);
      await vi.waitFor(() => expect(run).toHaveBeenCalled(), { timeout: 5000 });
      await run.mock.results[0]?.value;
      expect(message.reply).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
      const deps = createAiChatDeps(
        { ...container, client, stores: client.stores } as never,
        botId,
      );
      for (const word of ['act', ...actionNames]) {
        expect(deps?.isCommand(word), word).toBe(true);
        expect(deps?.yieldsMention?.(word), word).toBe(true);
      }
    } finally {
      client.id = previous.id;
      container.aiChat = previous.aiChat;
      container.db = previous.db;
    }
  });
});
