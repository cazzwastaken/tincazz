import { container } from '@sapphire/framework';
import { ApplicationCommandType, Events } from 'discord.js';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import { openDatabase } from '../src/db/index.js';
import { createAiChatDeps } from '../src/features/ai-chat/deps.js';
import { setAiChatEnabled } from '../src/features/ai-chat/index.js';
import { messages } from '../src/features/imaging/index.js';
import { shipText, shipUsage } from '../src/features/social/index.js';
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
let carol: ReturnType<typeof socialUser>;
const party = (u: ReturnType<typeof socialUser>) => ({
  id: u.id,
  name: u.globalName,
  avatarUrl: `${cdn}/avatars/${u.id}/a.png`,
});

beforeAll(async () => {
  client = createClient(testEnv);
  await client.stores.load();
  const commands = client.stores.get('commands');
  const ship = commands.get('ship');
  if (!ship?.registerApplicationCommands) throw new Error('ship command not loaded');
  await ship.registerApplicationCommands(ship.applicationCommandRegistry);
  for (const name of ship.applicationCommandRegistry.contextMenuCommands) {
    commands.aliases.set(name, ship);
  }
});

beforeEach(() => {
  vi.spyOn(client.channels, 'fetch').mockResolvedValue({
    type: 0,
    isDMBased: () => false,
    isThread: () => false,
  } as never);
  stubUserFetch(client);
  // Fresh users each test: the image cooldown is per user.
  alice = freshUser('Alice');
  bob = freshUser('Bob');
  carol = freshUser('Carol');
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('/ship', () => {
  it('one user ships them with the invoker, invoker first', async () => {
    const fetchMock = await stubAvatarFetch();
    const slash = socialInteraction(client, 'ship', alice, { options: { user: bob } });
    client.emit(Events.InteractionCreate, slash as never);
    await vi.waitFor(() => expect(slash.editReply).toHaveBeenCalled(), { timeout: 8000 });
    const sent = slash.editReply.mock.calls[0]?.[0] as { content: string };
    expect(sent.content).toBe(shipText(party(alice), party(bob)));
    const meta = await sentGif(sent, 'ship.gif');
    expect([meta.width, meta.pages ?? 1]).toEqual([512, 1]);
    expect(fetchedUrls(fetchMock)).toEqual([
      `${cdn}/avatars/${alice.id}/a.png`,
      `${cdn}/avatars/${bob.id}/a.png`,
    ]);
  });

  it('two users ship each other in the order given', async () => {
    await stubAvatarFetch();
    const slash = socialInteraction(client, 'ship', alice, {
      options: { user: bob, other: carol },
    });
    client.emit(Events.InteractionCreate, slash as never);
    await vi.waitFor(() => expect(slash.editReply).toHaveBeenCalled(), { timeout: 8000 });
    const sent = slash.editReply.mock.calls[0]?.[0] as { content: string };
    expect(sent.content).toBe(shipText(party(bob), party(carol)));
  });

  it('the Ship user menu ships the invoker with the target', async () => {
    await stubAvatarFetch();
    const menu = socialInteraction(
      client,
      'Ship',
      alice,
      {},
      {
        isChatInputCommand: () => false,
        isContextMenuCommand: () => true,
        isUserContextMenuCommand: () => true,
        isMessageContextMenuCommand: () => false,
        commandType: ApplicationCommandType.User,
        targetUser: carol,
        targetMember: null,
      },
    );
    client.emit(Events.InteractionCreate, menu as never);
    await vi.waitFor(() => expect(menu.editReply).toHaveBeenCalled(), { timeout: 8000 });
    const sent = menu.editReply.mock.calls[0]?.[0] as { content: string };
    expect(sent.content).toBe(shipText(party(alice), party(carol)));
  });
});

describe('?ship', () => {
  it('ships the author with a named user', async () => {
    await stubAvatarFetch();
    const reply = await replyOf(client, socialMessage(client, `?ship <@${bob.id}>`, alice));
    expect(reply.content).toBe(shipText(party(alice), party(bob)));
    await sentGif(reply, 'ship.gif');
  });

  it('ships two named users (IDs work too)', async () => {
    await stubAvatarFetch();
    const reply = await replyOf(
      client,
      socialMessage(client, `?ship ${bob.id} <@!${carol.id}>`, alice),
    );
    expect(reply.content).toBe(shipText(party(bob), party(carol)));
  });

  it('a reply ships the author with the replied-to author', async () => {
    await stubAvatarFetch();
    const replied = { ...socialMessage(client, 'hello', carol), guildId: '2' };
    const reply = await replyOf(
      client,
      socialMessage(client, '?ship', alice, { replyTo: replied }),
    );
    expect(reply.content).toBe(shipText(party(alice), party(carol)));
  });

  it('shows the usage for nothing, a word or three users, without fetching', async () => {
    const fetchMock = await stubAvatarFetch();
    for (const content of ['?ship', '?ship love', `?ship ${bob.id} ${bob.id} ${bob.id}`]) {
      const reply = await replyOf(client, socialMessage(client, content, freshUser('Dee')));
      expect(cardText(reply as never)).toBe(shipUsage('?'));
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('says so for a user it cannot find', async () => {
    await stubAvatarFetch();
    const reply = await replyOf(client, socialMessage(client, '?ship 100000000000000077', alice));
    expect(cardText(reply as never)).toContain(messages.userNotFound);
  });
});

describe('mentions', () => {
  const botId = '123456789012345678';

  it('"@bot ship ..." is left to AI chat where it answers', async () => {
    const fetchMock = await stubAvatarFetch();
    const previous = { id: client.id, aiChat: container.aiChat, db: container.db };
    client.id = botId;
    container.db = openDatabase(':memory:');
    container.aiChat = {} as never;
    setAiChatEnabled(container.db, '2', true, 1);
    try {
      const ship = client.stores.get('commands').get('ship');
      if (!ship?.messageRun) throw new Error('ship command not loaded');
      const run = vi.spyOn(ship, 'messageRun');
      const message = socialMessage(client, `<@${botId}> ship names for my band?`, alice);
      client.emit(Events.MessageCreate, message as never);
      await vi.waitFor(() => expect(run).toHaveBeenCalled(), { timeout: 5000 });
      await run.mock.results[0]?.value;
      expect(message.reply).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
      const deps = createAiChatDeps(
        { ...container, client, stores: client.stores } as never,
        botId,
      );
      expect(deps?.yieldsMention?.('ship')).toBe(true);
    } finally {
      client.id = previous.id;
      container.aiChat = previous.aiChat;
      container.db = previous.db;
    }
  });
});
