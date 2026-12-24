import { container, Events } from '@sapphire/framework';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import { openDatabase } from '../src/db/index.js';
import { errorReply } from '../src/features/ui/index.js';
import { unansweredAfterMs } from '../src/listeners/unanswered-components.js';
import { testEnv } from './support/env.js';

// Sapphire keeps global state: share one client across the tests in this file.
let client: ReturnType<typeof createClient>;
const logged = vi.fn();

beforeAll(async () => {
  client = createClient(testEnv);
  await client.stores.load();
});
beforeEach(() => {
  container.db = openDatabase(':memory:');
  container.logger = { warn: vi.fn(), info: vi.fn(), debug: vi.fn(), error: logged } as never;
  logged.mockClear();
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

type Kind = 'button' | 'select' | 'modal' | 'command';

/** An interaction no handler decodes. `guild` null with a guild id is a server without the bot. */
function stub(kind: Kind, where: { guildId: string | null; cached: boolean }) {
  return {
    id: '42',
    customId: 'poll:close:17',
    guildId: where.guildId,
    guild: where.cached ? { id: where.guildId } : null,
    user: { id: '5' },
    replied: false,
    deferred: false,
    isChatInputCommand: () => kind === 'command',
    isContextMenuCommand: () => false,
    isAutocomplete: () => false,
    isButton: () => kind === 'button',
    isAnySelectMenu: () => kind === 'select',
    isStringSelectMenu: () => kind === 'select',
    isChannelSelectMenu: () => false,
    isRoleSelectMenu: () => false,
    isUserSelectMenu: () => false,
    isMentionableSelectMenu: () => false,
    values: [] as string[],
    isMessageComponent: () => kind === 'button' || kind === 'select',
    isModalSubmit: () => kind === 'modal',
    isRepliable: () => true,
    reply: vi.fn(async (_payload: unknown) => undefined),
    followUp: vi.fn(async (_payload: unknown) => undefined),
  };
}

const server = { guildId: '1', cached: true };
const stale = (what: string) =>
  errorReply(
    `This ${what} is from an older version of the bot and no longer works. Run the command again.`,
  );

const press = (interaction: ReturnType<typeof stub>) =>
  client.emit(Events.InteractionCreate, interaction as never);

describe('a component no handler decodes', () => {
  it('is answered privately just before Discord would show a failure', async () => {
    const interaction = stub('button', server);
    press(interaction);
    await vi.advanceTimersByTimeAsync(unansweredAfterMs - 1);
    expect(interaction.reply).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(interaction.reply).toHaveBeenCalledTimes(1);
    expect(interaction.reply).toHaveBeenCalledWith(stale('button'));
    expect(unansweredAfterMs).toBeLessThan(3000);
  });

  it('names what was used, in a server, a server without the bot and a DM', async () => {
    const places = [server, { guildId: '1', cached: false }, { guildId: null, cached: false }];
    for (const [kind, what] of [
      ['button', 'button'],
      ['select', 'menu'],
      ['modal', 'form'],
    ] as const) {
      for (const where of places) {
        const interaction = stub(kind, where);
        press(interaction);
        await vi.advanceTimersByTimeAsync(unansweredAfterMs);
        expect(interaction.reply, `${kind} ${JSON.stringify(where)}`).toHaveBeenCalledTimes(1);
        expect(interaction.reply).toHaveBeenCalledWith(stale(what));
      }
    }
  });

  it('is left alone once something answered or deferred it', async () => {
    for (const state of ['replied', 'deferred'] as const) {
      const interaction = stub('button', server);
      press(interaction);
      await vi.advanceTimersByTimeAsync(unansweredAfterMs / 2);
      interaction[state] = true;
      await vi.advanceTimersByTimeAsync(unansweredAfterMs);
      expect(interaction.reply).not.toHaveBeenCalled();
    }
  });

  it('is left to the handler that decoded it, however slow that handler is', async () => {
    const interaction = stub('button', server);
    press(interaction);
    client.emit(Events.InteractionHandlerParseSome, {} as never, { interaction } as never);
    await vi.advanceTimersByTimeAsync(unansweredAfterMs * 5);
    expect(interaction.reply).not.toHaveBeenCalled();
  });

  it('swallows a reply that lost the race with a handler', async () => {
    const interaction = stub('button', server);
    interaction.reply.mockRejectedValue(new Error('Interaction has already been acknowledged.'));
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      press(interaction);
      await vi.advanceTimersByTimeAsync(unansweredAfterMs);
      expect(interaction.reply).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(10);
    } finally {
      process.off('unhandledRejection', unhandled);
    }
    expect(unhandled).not.toHaveBeenCalled();
    // Sapphire would report a throwing listener through its listener error log.
    expect(logged).not.toHaveBeenCalled();
  });

  it('ignores commands, which have their own error replies', async () => {
    const interaction = stub('command', server);
    // Only this listener: Sapphire's own would go on to look the command up.
    await client.stores
      .get('listeners')
      .get('UnansweredComponentReply')
      ?.run(interaction as never);
    await vi.advanceTimersByTimeAsync(unansweredAfterMs);
    expect(interaction.reply).not.toHaveBeenCalled();
  });
});

describe('a handler whose parse threw', () => {
  const failParse = (interaction: ReturnType<typeof stub>, error: unknown) =>
    client.emit(Events.InteractionHandlerParseError, error, {
      interaction,
      handler: { name: 'gamba-buttons', location: { full: '/src/x.ts' } },
    } as never);

  it('is logged once with the IDs, and the user gets the generic error', async () => {
    const interaction = stub('button', server);
    const boom = new Error('boom');
    press(interaction);
    failParse(interaction, boom);
    await vi.advanceTimersByTimeAsync(unansweredAfterMs);
    expect(interaction.reply).toHaveBeenCalledTimes(1);
    expect(interaction.reply).toHaveBeenCalledWith(
      errorReply('Something went wrong running that. It has been logged.'),
    );
    // Once: this listener replaces Sapphire's own, which would log the same error again.
    expect(logged).toHaveBeenCalledTimes(1);
    expect(logged).toHaveBeenCalledWith(
      'Interaction handler "gamba-buttons" could not parse an interaction (guild 1, interaction 42)',
      boom,
    );
    expect(JSON.stringify(logged.mock.calls)).not.toContain('poll:close');
  });

  it('adds nothing when another handler took the interaction', async () => {
    const interaction = stub('button', server);
    press(interaction);
    failParse(interaction, new Error('boom'));
    client.emit(Events.InteractionHandlerParseSome, {} as never, { interaction } as never);
    await vi.advanceTimersByTimeAsync(unansweredAfterMs * 2);
    expect(interaction.reply).not.toHaveBeenCalled();
    expect(interaction.followUp).not.toHaveBeenCalled();
    expect(logged).toHaveBeenCalledTimes(1);
  });
});
