import { container } from '@sapphire/framework';
import { Events, MessageFlags } from 'discord.js';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import { openDatabase } from '../src/db/index.js';
import { playerStats, wallets } from '../src/db/schema.js';
import { botsHaveNoWallets, findWallet } from '../src/features/economy/index.js';
import { messages } from '../src/features/imaging/index.js';
import { unknownBoard } from '../src/features/stats/index.js';
import { cardText } from './support/card.js';
import { testEnv } from './support/env.js';

// Snowflake-length IDs, so the user argument reads mentions of them.
const author = '100000000000000001';
const bob = '100000000000000002';
const botUser = '100000000000000003';

let client: ReturnType<typeof createClient>;

beforeAll(async () => {
  client = createClient(testEnv);
  await client.stores.load();
  const users: Record<string, { id: string; bot: boolean }> = {
    [bob]: { id: bob, bot: false },
    [botUser]: { id: botUser, bot: true },
  };
  vi.spyOn(client.users, 'fetch').mockImplementation((async (id: string) => {
    const user = users[id];
    if (!user) throw new Error('Unknown User');
    return { ...user, displayAvatarURL: () => 'https://cdn.discordapp.com/x.png' };
  }) as never);
});

beforeEach(() => {
  container.db = openDatabase(':memory:');
});

function message(content: string) {
  return {
    content,
    createdTimestamp: 1000,
    author: {
      bot: false,
      id: author,
      toString: () => `<@${author}>`,
      displayAvatarURL: () => 'https://cdn.discordapp.com/a.png',
    },
    webhookId: null,
    system: false,
    guild: { id: '2', members: { me: { id: '9' }, fetchMe: async () => ({ id: '9' }) } },
    guildId: '2',
    channelId: '3',
    channel: {
      id: '3',
      type: 0,
      isDMBased: () => false,
      isThread: () => false,
      permissionsFor: () => ({ has: () => true }),
    },
    client,
    reply: vi.fn(async (_payload: unknown) => ({})),
  };
}

async function run(content: string) {
  const msg = message(content);
  client.emit(Events.MessageCreate, msg as never);
  await vi.waitFor(() => expect(msg.reply).toHaveBeenCalledTimes(1), { timeout: 2000 });
  return msg.reply.mock.calls[0]?.[0] as { flags?: number };
}

describe.each(['?stats', '?balance'])('%s with a member', (command) => {
  it.each(['somebody', '<@100000000000000009>'])(
    'says it cannot find %s instead of showing the caller',
    async (named) => {
      const reply = await run(`${command} ${named}`);
      expect(cardText(reply)).toBe(messages.userNotFound);
      expect((reply.flags ?? 0) & MessageFlags.Ephemeral).toBe(0);
      expect(findWallet(container.db, '2', author)).toBeUndefined();
    },
  );

  it('refuses a bot in the channel, not privately', async () => {
    const reply = await run(`${command} <@${botUser}>`);
    expect(cardText(reply)).toContain(botsHaveNoWallets);
    expect((reply.flags ?? 0) & MessageFlags.Ephemeral).toBe(0);
    expect(findWallet(container.db, '2', author)).toBeUndefined();
  });
});

describe('?stats, ?rank and ?profile', () => {
  it.each(['?stats', '?rank', '?profile'])('%s shows the caller profile', async (content) => {
    const reply = await run(content);
    expect(cardText(reply)).toContain('## Stats');
    expect(findWallet(container.db, '2', author)?.balance).toBe(1000);
  });

  it('shows a mentioned player without creating their wallet', async () => {
    const reply = await run(`?rank <@${bob}>`);
    expect(cardText(reply)).toContain(`<@${bob}> hasn't played yet.`);
    expect(findWallet(container.db, '2', bob)).toBeUndefined();
  });
});

describe('?balance', () => {
  it.each(['?balance', '?bal'])('%s shows the caller wallet', async (content) => {
    expect(cardText(await run(content))).toContain(`<@${author}> has **1,000** coins`);
  });

  it('shows a mentioned player', async () => {
    expect(cardText(await run(`?balance <@${bob}>`))).toContain(`<@${bob}> hasn't played yet.`);
  });
});

describe('?leaderboard, ?lb and ?top', () => {
  it.each(['?leaderboard', '?lb', '?top'])('%s shows the coins board', async (content) => {
    container.db
      .insert(wallets)
      .values({ guildId: '2', userId: bob, balance: 500, createdAt: 0 })
      .run();
    const text = cardText(await run(content));
    expect(text).toContain('## Leaderboard · Coins');
    expect(text).toContain(`<@${bob}>`);
  });

  it.each([
    ['?top dice', 'Dice net'],
    ['?lb JP', 'Jackpots'],
    ['?leaderboard biggest-win', 'Biggest spin win'],
    ['?top cf', 'Coinflip net (vs bot)'],
    ['?top dice please', 'Dice net'],
  ])('%s picks a board', async (content, label) => {
    container.db
      .insert(wallets)
      .values({ guildId: '2', userId: bob, balance: 0, createdAt: 0 })
      .run();
    container.db.insert(playerStats).values({ guildId: '2', userId: bob }).run();
    expect(cardText(await run(content))).toContain(`## Leaderboard · ${label}`);
  });

  it('refuses an unknown board', async () => {
    const reply = await run('?top <@&5> nonsense');
    expect(cardText(reply)).toBe(unknownBoard);
  });
});
