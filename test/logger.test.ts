import { inspect } from 'node:util';
import { LogLevel } from '@sapphire/framework';
import { DiscordAPIError, RESTJSONErrorCodes } from 'discord.js';
import * as fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import { RedactingLogger, redactLogValue } from '../src/logger.js';
import { testEnv } from './support/env.js';

const secret = 'SECRET MEMBER TEXT';

function apiError(url = '/channels/1/messages', body: unknown = { content: secret }) {
  return new DiscordAPIError(
    { message: 'Missing Access', code: RESTJSONErrorCodes.MissingAccess },
    RESTJSONErrorCodes.MissingAccess,
    403,
    'POST',
    url,
    { body },
  );
}

describe('redactLogValue', () => {
  it('drops the request body of a Discord error and keeps what explains it', () => {
    const error = apiError();
    expect(inspect(error)).toContain(secret);
    const shown = inspect(redactLogValue(error));
    expect(shown).not.toContain(secret);
    expect(shown).toContain('DiscordAPIError[50001]: Missing Access');
    expect(shown).toContain('/channels/1/messages');
    expect(shown).toContain('403');
    // The original is untouched: a caller may still read it.
    expect(error.requestBody.json).toEqual({ content: secret });
  });

  it('masks webhook and interaction tokens in the URL', () => {
    const webhook = inspect(redactLogValue(apiError('/webhooks/12/aToken-xyz/messages/@original')));
    expect(webhook).not.toContain('aToken-xyz');
    expect(webhook).toContain('/webhooks/12/:token/messages/@original');
    const callback = inspect(redactLogValue(apiError('/interactions/34/anotherToken/callback')));
    expect(callback).not.toContain('anotherToken');
    expect(callback).toContain('/interactions/34/:token/callback');
  });

  it('redacts a Discord error found in a cause chain', () => {
    const wrapped = new Error('posting failed', {
      cause: new Error('send', { cause: apiError() }),
    });
    const shown = inspect(redactLogValue(wrapped));
    expect(shown).toContain('posting failed');
    expect(shown).toContain('DiscordAPIError[50001]');
    expect(shown).not.toContain(secret);
  });

  it('masks a token in an error that has no request body, such as a rate limit', () => {
    const limited = Object.assign(new Error('Too many requests'), {
      url: 'https://discord.com/api/v10/webhooks/12/rateToken/messages/@original',
      route: '/webhooks/12/rateToken/messages/@original',
    });
    const shown = inspect(redactLogValue(limited));
    expect(shown).not.toContain('rateToken');
    expect(shown).toContain('Too many requests');
    expect(limited.url).toContain('rateToken');
  });

  it('redacts Discord errors inside an AggregateError, an array or a plain object', () => {
    const shown = inspect(
      redactLogValue([new AggregateError([apiError()], 'all failed'), { error: apiError() }]),
      { depth: 6 },
    );
    expect(shown).toContain('all failed');
    expect(shown).not.toContain(secret);
  });

  it('masks tokens in a logged string and in strings inside plain objects and arrays', () => {
    expect(redactLogValue('failed: /webhooks/12/plainToken/messages/1')).toBe(
      'failed: /webhooks/12/:token/messages/1',
    );
    const shown = inspect(
      redactLogValue({
        route: '/interactions/34/objToken/callback',
        list: ['/webhooks/5/arrToken'],
      }),
    );
    expect(shown).not.toContain('objToken');
    expect(shown).not.toContain('arrToken');
    expect(shown).toContain('/interactions/34/:token/callback');
  });

  it('walks every own property of an error, not only its cause', () => {
    const error = Object.assign(new Error('failed'), {
      request: { url: '/webhooks/12/nestedToken/messages/@original' },
      inner: apiError(),
    });
    const shown = inspect(redactLogValue(error), { depth: 6 });
    expect(shown).not.toContain('nestedToken');
    expect(shown).not.toContain(secret);
    expect(error.request.url).toContain('nestedToken');
  });

  it('cuts a cycle instead of leading back to the unredacted original', () => {
    const loop: Record<string, unknown> = { url: '/webhooks/1/loopToken' };
    loop.self = loop;
    const error = Object.assign(new Error('cyclic'), { loop });
    error.cause = error;
    const copy = redactLogValue(loop) as Record<string, unknown>;
    expect(copy.self).toBe('[Circular]');
    expect(inspect(copy, { depth: 10 })).not.toContain('loopToken');
    expect(inspect(redactLogValue(error), { depth: 10 })).not.toContain('loopToken');
    expect(loop.self).toBe(loop);
  });

  it('keeps an own __proto__ key as a key', () => {
    const value = JSON.parse('{"__proto__": false}') as object;
    expect(redactLogValue(value)).toBe(value);
    const wrapped = JSON.parse('{"__proto__": false}') as Record<string, unknown>;
    wrapped.error = apiError();
    const copy = redactLogValue(wrapped) as Record<string, unknown>;
    expect(Object.hasOwn(copy, '__proto__')).toBe(true);
    expect(inspect(copy)).not.toContain(secret);
  });

  it('returns anything without a request body as it is', async () => {
    await fc.assert(
      fc.property(
        fc.anything({
          withNullPrototype: true,
          withObjectString: true,
          withSparseArray: true,
          withBoxedValues: true,
          withMap: true,
          withSet: true,
          withDate: true,
          withBigInt: true,
        }),
        (value) => {
          expect(redactLogValue(value)).toBe(value);
        },
      ),
      { numRuns: 2_000 },
    );
    const plain = new Error('plain');
    expect(redactLogValue(plain)).toBe(plain);
  });
});

describe('RedactingLogger', () => {
  it('writes redacted values', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      new RedactingLogger(LogLevel.Warn).warn('Could not post', apiError());
      expect(inspect(warn.mock.calls)).not.toContain(secret);
      expect(inspect(warn.mock.calls)).toContain('DiscordAPIError[50001]');
    } finally {
      warn.mockRestore();
    }
  });

  it('is the client logger, so the framework logs through it too', () => {
    const client = createClient(testEnv);
    expect(client.logger).toBeInstanceOf(RedactingLogger);
    expect(client.logger.has(LogLevel.Error)).toBe(true);
    expect(client.logger.has(LogLevel.Info)).toBe(false);
  });
});
