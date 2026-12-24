import { container, Events, UserError } from '@sapphire/framework';
import type { Interaction } from 'discord.js';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import { errorReply } from '../src/features/ui/index.js';
import { replyWithGenericError } from '../src/listeners/interaction-errors.js';
import { cardText } from './support/card.js';
import { testEnv } from './support/env.js';

const ephemeral = errorReply('Something went wrong running that. It has been logged.');

function stub(state: { replied?: boolean; deferred?: boolean; repliable?: boolean }) {
  return {
    id: '42',
    replied: state.replied ?? false,
    deferred: state.deferred ?? false,
    isRepliable: () => state.repliable ?? true,
    reply: vi.fn(async () => undefined),
    followUp: vi.fn(async () => undefined),
  };
}

const run = (interaction: ReturnType<typeof stub>) =>
  replyWithGenericError(interaction as unknown as Interaction);

describe('replyWithGenericError', () => {
  beforeAll(() => {
    // Creating the client is what sets container.logger.
    createClient(testEnv);
  });

  it('replies ephemerally when nothing was sent yet', async () => {
    const i = stub({});
    await run(i);

    expect(i.reply).toHaveBeenCalledWith(ephemeral);
    expect(i.followUp).not.toHaveBeenCalled();
  });

  it('follows up when the interaction already replied', async () => {
    const i = stub({ replied: true });
    await run(i);

    expect(i.followUp).toHaveBeenCalledWith(ephemeral);
    expect(i.reply).not.toHaveBeenCalled();
  });

  it('follows up when the interaction was deferred', async () => {
    const i = stub({ deferred: true });
    await run(i);

    expect(i.followUp).toHaveBeenCalledWith(ephemeral);
    expect(i.reply).not.toHaveBeenCalled();
  });

  it('does nothing for non-repliable interactions', async () => {
    const i = stub({ repliable: false });
    await run(i);

    expect(i.reply).not.toHaveBeenCalled();
    expect(i.followUp).not.toHaveBeenCalled();
  });

  it('swallows and logs a failing error reply', async () => {
    const i = stub({});
    i.reply.mockRejectedValue(new Error('Unknown interaction'));
    const warn = vi.spyOn(container.logger, 'warn').mockImplementation(() => undefined);

    await expect(run(i)).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalled();
  });
});

describe('ContextMenuCommandErrorReply', () => {
  it('follows up on a deferred context menu command that threw', async () => {
    const client = createClient(testEnv);
    await client.stores.load();
    const i = stub({ deferred: true });
    client.emit(Events.ContextMenuCommandError, new Error('boom'), { interaction: i } as never);
    await vi.waitFor(() => expect(i.followUp).toHaveBeenCalledWith(ephemeral));
  });
});

describe('a prefix command that threw', () => {
  const secret = 'the text the member typed';
  const emit = async (error: unknown, reply = vi.fn(async (_payload?: unknown) => undefined)) => {
    const client = createClient(testEnv);
    await client.stores.load();
    const logged = vi.spyOn(container.logger, 'error').mockImplementation(() => undefined);
    const warn = vi.spyOn(container.logger, 'warn').mockImplementation(() => undefined);
    const message = { id: '7', guildId: '2', channelId: '3', content: `?gamba ${secret}`, reply };
    client.emit(Events.MessageCommandError, error, {
      message,
      command: { name: 'gamba', location: { full: '/src/commands/misc/gamba.ts' } },
    } as never);
    await vi.waitFor(() => expect(reply).toHaveBeenCalledTimes(1));
    return { reply, logged, warn };
  };

  it('gets a public error card, and one log line with the IDs and no message text', async () => {
    const boom = new Error('boom');
    const { reply, logged } = await emit(boom);
    const payload = reply.mock.calls[0]?.[0] as { allowedMentions?: unknown };
    expect(cardText(payload)).toBe('Something went wrong running that. It has been logged.');
    expect(payload.allowedMentions).toEqual({ parse: [] });
    // Once: this listener replaces Sapphire's own, which would log the same error again.
    expect(logged).toHaveBeenCalledTimes(1);
    expect(logged).toHaveBeenCalledWith(
      'Message command "gamba" failed (guild 2, channel 3, message 7)',
      boom,
    );
    expect(JSON.stringify(logged.mock.calls)).not.toContain(secret);
  });

  it('logs only the identifier of an argument error, which carries what was typed', async () => {
    const error = new UserError({ identifier: 'integerError', message: secret, context: secret });
    const { logged } = await emit(error);
    expect(logged).toHaveBeenCalledTimes(1);
    expect(logged).toHaveBeenCalledWith(
      'Message command "gamba" failed (guild 2, channel 3, message 7): integerError',
    );
  });

  it('swallows a failing error reply', async () => {
    const reply = vi.fn().mockRejectedValue(new Error('Missing Permissions'));
    const { warn } = await emit(new Error('boom'), reply);
    await vi.waitFor(() =>
      expect(warn).toHaveBeenCalledWith(
        'Could not send the error reply for message 7: Missing Permissions',
      ),
    );
  });
});
