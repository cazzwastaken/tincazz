import { container } from '@sapphire/framework';
import { ApplicationCommandType, Collection, Events, MessageFlags } from 'discord.js';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import { openDatabase } from '../src/db/index.js';
import { pendingCoinflipChallenges } from '../src/db/schema.js';
import {
  cannotChallengeBot,
  cannotChallengeSelf,
  clearChallenges,
  memberNotFound,
} from '../src/features/coinflip/index.js';
import { botsHaveNoWallets, findWallet } from '../src/features/economy/index.js';
import { messages } from '../src/features/imaging/index.js';
import { addGameChannel } from '../src/features/settings/game-channels.js';
import { testEnv } from './support/env.js';
import { makePng } from './support/images.js';
import { makeChatInput, makeUser } from './support/interaction.js';

let client: ReturnType<typeof createClient>;

beforeAll(async () => {
  client = createClient(testEnv);
  await client.stores.load();
  // Registration normally runs on ready and maps the context menu names to their commands.
  const commands = client.stores.get('commands');
  for (const piece of ['stats', 'balance', 'coinflip', 'gif']) {
    const command = commands.get(piece);
    if (!command?.registerApplicationCommands) throw new Error(`${piece} not loaded`);
    await command.registerApplicationCommands(command.applicationCommandRegistry);
    for (const name of command.applicationCommandRegistry.contextMenuCommands) {
      commands.aliases.set(name, command);
    }
  }
});

beforeEach(() => {
  container.db = openDatabase(':memory:');
  clearChallenges();
  vi.spyOn(client.channels, 'fetch').mockResolvedValue({
    type: 0,
    isDMBased: () => false,
    isThread: () => false,
  } as never);
});

afterEach(() => {
  clearChallenges();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const json = (value: unknown) => JSON.stringify(value);

function menu(commandName: string, userId: string, target: object) {
  const base = makeChatInput(client, { commandName, userId });
  return Object.assign(base, {
    isChatInputCommand: () => false,
    isContextMenuCommand: () => true,
    isUserContextMenuCommand: () => 'targetUser' in target,
    isMessageContextMenuCommand: () => 'targetMessage' in target,
    commandType:
      'targetUser' in target ? ApplicationCommandType.User : ApplicationCommandType.Message,
    deferReply: vi.fn(async () => undefined),
    deleteReply: vi.fn(async () => undefined),
    followUp: vi.fn(async (_options: unknown) => undefined),
    ...target,
  });
}

const onUser = (name: string, userId: string, user = makeUser('5'), member: object | null = {}) =>
  menu(name, userId, { targetUser: user, targetMember: member });

async function emit(interaction: object, done: () => void) {
  client.emit(Events.InteractionCreate, interaction as never);
  await vi.waitFor(done, { timeout: 3000 });
}

const replied = async (interaction: ReturnType<typeof menu>) => {
  await emit(interaction, () => expect(interaction.reply).toHaveBeenCalledTimes(1));
  return (interaction.reply.mock.calls[0] as unknown as [{ flags: number }])[0];
};

describe.each([
  ['Stats', "<@5> hasn't played yet."],
  ['Balance', "<@5> hasn't played yet."],
])('the %s user menu', (name, unplayed) => {
  it('shows the clicked user without creating their wallet', async () => {
    const reply = await replied(onUser(name, '1'));
    expect(json(reply)).toContain(unplayed);
    expect(findWallet(container.db, '2', '5')).toBeUndefined();
  });

  it('creates the wallet of a caller who clicks themselves', async () => {
    await replied(onUser(name, '1', makeUser('1')));
    expect(findWallet(container.db, '2', '1')?.balance).toBe(1000);
  });

  it('refuses a bot privately', async () => {
    const reply = await replied(onUser(name, '1', makeUser('6', true)));
    expect(json(reply)).toContain(botsHaveNoWallets);
    expect(reply.flags & MessageFlags.Ephemeral).toBeTruthy();
  });
});

describe('the Coinflip challenge user menu', () => {
  const challenges = () => container.db.select().from(pendingCoinflipChallenges).all();

  it('challenges the clicked member for the default bet and pings only them', async () => {
    const reply = await replied(onUser('Coinflip challenge', '11'));
    expect(reply).toMatchObject({ allowedMentions: { users: ['5'] } });
    await vi.waitFor(() => expect(challenges()).toHaveLength(1));
    expect(challenges()[0]).toMatchObject({
      challengerId: '11',
      opponentId: '5',
      bet: 10,
      side: 'heads',
    });
  });

  it.each([
    ['yourself', makeUser('12'), {}, cannotChallengeSelf],
    ['a bot', makeUser('6', true), {}, cannotChallengeBot],
    ['someone who left', makeUser('5'), null, memberNotFound],
  ])('refuses %s', async (_name, user, member, text) => {
    const reply = await replied(onUser('Coinflip challenge', '12', user, member));
    expect(json(reply)).toContain(json(text).slice(1, -1));
    expect(reply.flags & MessageFlags.Ephemeral).toBeTruthy();
    expect(challenges()).toHaveLength(0);
  });

  it('is limited to the game channels', async () => {
    addGameChannel(container.db, '2', '999', 1);
    const reply = await replied(onUser('Coinflip challenge', '13'));
    expect(reply.flags & MessageFlags.Ephemeral).toBeTruthy();
    expect(challenges()).toHaveLength(0);
  });
});

describe('the Convert to GIF message menu', () => {
  const url = 'https://cdn.discordapp.com/attachments/1/2/a.png';
  const target = (overrides: object = {}) => ({
    guildId: '2',
    content: '',
    attachments: new Collection([['1', { url, contentType: 'image/png' }]]),
    embeds: [],
    stickers: new Collection(),
    ...overrides,
  });

  async function stubFetch() {
    const png = await makePng({ width: 32, height: 32 });
    const fetchMock = vi.fn(async (_url: URL) => new Response(new Uint8Array(png)));
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }

  it("sends the target message's image as a GIF", async () => {
    const fetchMock = await stubFetch();
    const interaction = menu('Convert to GIF', '21', { targetMessage: target() });
    await emit(interaction, () => expect(interaction.editReply).toHaveBeenCalled());
    expect(interaction.editReply.mock.calls[0]?.[0]).toMatchObject({
      files: [{ name: 'image.gif' }],
    });
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(url);
  });

  it.each([
    ['no image', '22', { attachments: new Collection() }, messages.notImage],
    [
      'a spoiler',
      '23',
      { attachments: new Collection([['1', { url, contentType: 'image/png', spoiler: true }]]) },
      messages.spoiler,
    ],
    ['another guild', '24', { guildId: '9' }, messages.messageNotFound],
  ])('refuses a target with %s privately', async (_name, userId, overrides, text) => {
    const fetchMock = await stubFetch();
    const interaction = menu('Convert to GIF', userId, { targetMessage: target(overrides) });
    await emit(interaction, () => expect(interaction.followUp).toHaveBeenCalled());
    expect(json(interaction.followUp.mock.calls[0])).toContain(json(text).slice(1, -1));
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
