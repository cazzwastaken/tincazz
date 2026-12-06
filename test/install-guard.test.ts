import { container, type Precondition, type SapphireClient } from '@sapphire/framework';
import { MessageFlags } from 'discord.js';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import { openDatabase } from '../src/db/index.js';
import { encodeAppealId } from '../src/features/appeals/index.js';
import { encodeSpinId } from '../src/features/gamba/custom-ids.js';
import {
  addBotText,
  botMissing,
  dmHandlers,
  utilityCommands,
  utilityHandlers,
} from '../src/features/install/index.js';
import { testEnv } from './support/env.js';

let client: SapphireClient;

beforeAll(async () => {
  client = createClient(testEnv);
  await client.stores.load();
});

beforeEach(() => {
  container.db = openDatabase(':memory:');
  container.logger = { warn: vi.fn(), info: vi.fn(), error: vi.fn() } as never;
});

/** An interaction stub: `guild` null with a guild id is a server the bot is not in. */
function interaction(guildId: string | null, cached: boolean) {
  return {
    guildId,
    guild: cached ? { id: guildId } : null,
    replied: false,
    deferred: false,
    reply: vi.fn(async () => ({})),
  };
}

describe('botMissing', () => {
  it('is true only for a server that is not in the cache', () => {
    expect(botMissing(interaction('1', false) as never)).toBe(true);
    expect(botMissing(interaction('1', true) as never)).toBe(false);
    expect(botMissing(interaction(null, false) as never)).toBe(false);
  });
});

describe('the bot-in-server precondition', () => {
  const precondition = () => {
    const found = client.stores.get('preconditions').get('BotInServer');
    expect(found, 'BotInServer is loaded').toBeDefined();
    expect(found?.position, 'BotInServer is a global precondition').not.toBeNull();
    return found as Precondition & {
      chatInputRun: NonNullable<Precondition['chatInputRun']>;
      contextMenuRun: NonNullable<Precondition['contextMenuRun']>;
      messageRun: NonNullable<Precondition['messageRun']>;
    };
  };
  const commands = () => [...client.stores.get('commands').values()];

  it('refuses every server command in a server without the bot', async () => {
    const servers = commands().filter((c) => !utilityCommands.includes(c.name));
    expect(servers.length).toBeGreaterThan(10);
    for (const command of servers) {
      for (const run of ['chatInputRun', 'contextMenuRun'] as const) {
        const result = await precondition()[run](
          interaction('1', false) as never,
          command as never,
          {} as never,
        );
        expect(result.isErr(), `${command.name} ${run}`).toBe(true);
        expect(result.unwrapErr().message).toBe(addBotText);
      }
    }
  });

  it('lets server commands run where the bot is, and utilities everywhere', async () => {
    for (const command of commands()) {
      const ok = await precondition().chatInputRun(
        interaction('1', true) as never,
        command as never,
        {} as never,
      );
      expect(ok.isOk()).toBe(true);
    }
    for (const command of commands().filter((c) => utilityCommands.includes(c.name))) {
      for (const where of [interaction('1', false), interaction(null, false)]) {
        const ok = await precondition().contextMenuRun(
          where as never,
          command as never,
          {} as never,
        );
        expect(ok.isOk(), command.name).toBe(true);
      }
    }
  });

  it('names real utility commands', () => {
    const names = commands().map((c) => c.name);
    for (const name of utilityCommands) expect(names).toContain(name);
  });
});

describe('component handlers', () => {
  it('guards every handler but the utility ones', () => {
    const handlers = [...client.stores.get('interaction-handlers').values()];
    const exempt = [...utilityHandlers, ...dmHandlers];
    for (const name of exempt) expect(handlers.map((h) => h.name)).toContain(name);
    for (const handler of handlers) {
      // Sapphire loads pieces through Node's own import, so `instanceof` would compare two copies
      // of the class: check the method the base class requires instead.
      expect(
        typeof Reflect.get(handler, 'parseServer') === 'function',
        `${handler.name} must extend ServerInteractionHandler`,
      ).toBe(!exempt.includes(handler.name));
    }
  });

  it('runs the DM handlers only in a DM, never in a server', async () => {
    const ban = {
      guildId: '100000000000000001',
      caseId: 1,
      interactionId: '100000000000000002',
    };
    const ids = {
      'appeal-open': encodeAppealId({ ...ban, kind: 'open' }),
      'appeal-form': encodeAppealId({ ...ban, kind: 'form' }),
    };
    expect(Object.keys(ids).sort()).toEqual([...dmHandlers].sort());
    for (const [name, customId] of Object.entries(ids)) {
      const handler = client.stores.get('interaction-handlers').get(name);
      for (const where of [interaction('1', true), interaction('1', false)]) {
        const raw = { ...where, customId };
        expect((await handler?.parse(raw as never))?.isNone(), name).toBe(true);
        expect(raw.reply).not.toHaveBeenCalled();
      }
      const dm = { ...interaction(null, false), customId };
      expect((await handler?.parse(dm as never))?.isSome(), name).toBe(true);
    }
  });

  it('answers a server card in a server without the bot, and runs nothing', async () => {
    const handler = client.stores.get('interaction-handlers').get('gamba-buttons');
    const customId = encodeSpinId({ action: 'again', userId: '7', bet: 10 });
    const raw = { ...interaction('1', false), customId };
    const parsed = await handler?.parse(raw as never);
    expect(parsed?.isNone()).toBe(true);
    expect(raw.reply).toHaveBeenCalledWith(expect.objectContaining({ flags: expect.any(Number) }));
    const flags = (raw.reply.mock.calls[0] as unknown as [{ flags: number }])[0].flags;
    expect(flags & MessageFlags.Ephemeral).toBe(MessageFlags.Ephemeral);

    const cached = { ...interaction('1', true), customId };
    expect((await handler?.parse(cached as never))?.isSome()).toBe(true);
    expect(cached.reply).not.toHaveBeenCalled();
  });

  it('ignores IDs it cannot decode, wherever it is', async () => {
    const handler = client.stores.get('interaction-handlers').get('gamba-buttons');
    const raw = { ...interaction('1', false), customId: 'nope' };
    expect((await handler?.parse(raw as never))?.isNone()).toBe(true);
    expect(raw.reply).not.toHaveBeenCalled();
  });
});
