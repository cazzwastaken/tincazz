import { container } from '@sapphire/framework';
import { Events, SlashCommandBuilder } from 'discord.js';
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { createClient } from '../src/client.js';
import { openDatabase } from '../src/db/index.js';
import { socialActions } from '../src/db/schema.js';
import { createAiChatDeps } from '../src/features/ai-chat/deps.js';
import { setAiChatEnabled } from '../src/features/ai-chat/index.js';
import { messages } from '../src/features/imaging/index.js';
import { actionNames, actUsage, pairCounts, recordAction } from '../src/features/social/index.js';
import { cardText } from './support/card.js';
import { testEnv } from './support/env.js';
import {
  cdn,
  fetchedUrls,
  freshUser,
  notAMember,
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
  container.db = openDatabase(':memory:');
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
    expect(sent.content).toBe('🤗 **Alice** hugs **Bob**\n-# First hug from Alice to Bob!');
    const meta = await sentGif(sent, 'hug.gif');
    expect([meta.width, meta.pageHeight]).toEqual([360, 220]);
    expect(fetchedUrls(fetchMock)).toEqual([avatar(alice), avatar(bob)]);
  });

  it('does not count the same pair and action again inside the cooldown', async () => {
    await stubAvatarFetch();
    recordAction(container.db, {
      guildId: '2',
      action: 'kiss',
      fromUserId: alice.id,
      toUserId: bob.id,
      now: Date.now(),
    });
    const slash = socialInteraction(client, 'act', alice, {
      subcommand: 'kiss',
      options: { user: bob },
    });
    client.emit(Events.InteractionCreate, slash as never);
    await vi.waitFor(() => expect(slash.editReply).toHaveBeenCalled(), { timeout: 8000 });
    expect((slash.editReply.mock.calls[0]?.[0] as { content?: string } | undefined)?.content).toBe(
      "😘 **Alice** kisses **Bob**\n-# That's 1 kiss from Alice to Bob.",
    );
    expect(pairCounts(container.db, '2', alice.id, bob.id)).toEqual([
      { action: 'kiss', given: 1, received: 0 },
    ]);
  });

  it('counts nothing in a DM or a server without the bot', async () => {
    await stubAvatarFetch();
    for (const where of [
      { guildId: null, guild: null },
      { guildId: '77', guild: null },
    ]) {
      const user = freshUser('Alice');
      const slash = socialInteraction(
        client,
        'act',
        user,
        { subcommand: 'hug', options: { user: bob } },
        where,
      );
      client.emit(Events.InteractionCreate, slash as never);
      await vi.waitFor(() => expect(slash.editReply).toHaveBeenCalled(), { timeout: 8000 });
      expect(
        (slash.editReply.mock.calls[0]?.[0] as { content?: string } | undefined)?.content,
      ).toBe('🤗 **Alice** hugs **Bob**');
    }
    expect(container.db.select().from(socialActions).all()).toEqual([]);
  });

  it('counts nothing when the chosen user is not a member of the server', async () => {
    await stubAvatarFetch();
    const gone = notAMember(freshUser('Gone'));
    const slash = socialInteraction(client, 'act', alice, {
      subcommand: 'hug',
      options: { user: gone },
    });
    client.emit(Events.InteractionCreate, slash as never);
    await vi.waitFor(() => expect(slash.editReply).toHaveBeenCalled(), { timeout: 8000 });
    expect((slash.editReply.mock.calls[0]?.[0] as { content?: string } | undefined)?.content).toBe(
      '🤗 **Alice** hugs **Gone**',
    );
    expect(container.db.select().from(socialActions).all()).toEqual([]);
  });

  it('counts nothing for a bot target, Tincazz included', async () => {
    await stubAvatarFetch();
    const tincazz = freshUser('Tincazz', true);
    const previous = client.user;
    Object.assign(client, { user: tincazz });
    onTestFinished(() => {
      Object.assign(client, { user: previous });
    });
    for (const target of [freshUser('Robo', true), tincazz]) {
      const slash = socialInteraction(client, 'act', freshUser('Alice'), {
        subcommand: 'poke',
        options: { user: target },
      });
      client.emit(Events.InteractionCreate, slash as never);
      await vi.waitFor(() => expect(slash.editReply).toHaveBeenCalled(), { timeout: 8000 });
      expect(
        (slash.editReply.mock.calls[0]?.[0] as { content?: string } | undefined)?.content,
      ).not.toContain('-#');
    }
    expect(container.db.select().from(socialActions).all()).toEqual([]);
  });

  it('/act stats shows the counts, and refuses where nothing is counted', async () => {
    recordAction(container.db, {
      guildId: '2',
      action: 'bonk',
      fromUserId: bob.id,
      toUserId: alice.id,
      now: 0,
    });
    const slash = socialInteraction(client, 'act', alice, {
      subcommand: 'stats',
      options: { user: bob },
    });
    client.emit(Events.InteractionCreate, slash as never);
    await vi.waitFor(() => expect(slash.reply).toHaveBeenCalled(), { timeout: 5000 });
    expect(cardText(slash.reply.mock.calls[0]?.[0] as never)).toBe(
      '### 💞 Alice and Bob\n🔨 **Bonks**: Alice → Bob **0** · Bob → Alice **1**',
    );
    const dm = socialInteraction(
      client,
      'act',
      freshUser('Eve'),
      { subcommand: 'stats', options: { user: bob } },
      { guildId: null, guild: null },
    );
    client.emit(Events.InteractionCreate, dm as never);
    await vi.waitFor(() => expect(dm.reply).toHaveBeenCalled(), { timeout: 5000 });
    expect(cardText(dm.reply.mock.calls[0]?.[0] as never)).toContain('kept per server');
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
    expect(reply.content).toBe('🔨 **Alice** bonks **Bob**\n-# First bonk from Alice to Bob!');
    await sentGif(reply, 'bonk.gif');
  });

  it('counts nothing when the target is not a member of the server', async () => {
    await stubAvatarFetch();
    const gone = notAMember(freshUser('Gone'));
    const reply = await replyOf(client, socialMessage(client, `?hug <@${gone.id}>`, alice));
    expect(reply.content).toBe('🤗 **Alice** hugs **Gone**');
    expect(container.db.select().from(socialActions).all()).toEqual([]);
  });

  it('?act takes the action as its first word', async () => {
    await stubAvatarFetch();
    const reply = await replyOf(client, socialMessage(client, `?act poke ${bob.id}`, alice));
    expect(reply.content?.split('\n')[0]).toBe('👉 **Alice** pokes **Bob**');
  });

  it('a reply acts on the replied-to author', async () => {
    const fetchMock = await stubAvatarFetch();
    const replied = socialMessage(client, 'hi', bob);
    const reply = await replyOf(
      client,
      socialMessage(client, '?slap', alice, { replyTo: replied }),
    );
    expect(reply.content?.split('\n')[0]).toBe('🖐️ **Alice** slaps **Bob**');
    expect(fetchedUrls(fetchMock)).toEqual([avatar(alice), avatar(bob)]);
  });

  it('a rough action on yourself draws you twice and downloads you once', async () => {
    const fetchMock = await stubAvatarFetch();
    const reply = await replyOf(client, socialMessage(client, `?bite <@${alice.id}>`, alice));
    expect(reply.content).toBe(
      "😬 **Alice** bites themselves. Are you okay?\n-# Alice's first bite to themselves.",
    );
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

  it('?act stats shows the counts between the author and a user', async () => {
    recordAction(container.db, {
      guildId: '2',
      action: 'hug',
      fromUserId: alice.id,
      toUserId: bob.id,
      now: 0,
    });
    const reply = await replyOf(client, socialMessage(client, `?act stats <@${bob.id}>`, alice));
    expect(cardText(reply as never)).toBe(
      '### 💞 Alice and Bob\n🤗 **Hugs**: Alice → Bob **1** · Bob → Alice **0**',
    );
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
