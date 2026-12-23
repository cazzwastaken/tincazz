import { DiscordAPIError, HTTPError, RESTJSONErrorCodes } from 'discord.js';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { classifyDiscordError } from '../src/features/moderation/discord-errors.js';

function apiError(status: number, code = RESTJSONErrorCodes.MissingPermissions) {
  return new DiscordAPIError({ code, message: 'Test' }, code, status, 'PUT', '/test', {});
}

describe('Discord error classifier', () => {
  it('treats a definite Discord rejection as refused', () => {
    expect(classifyDiscordError(apiError(403))).toBe('refused');
    expect(classifyDiscordError(apiError(404, RESTJSONErrorCodes.UnknownMember))).toBe('refused');
    expect(classifyDiscordError(apiError(400))).toBe('refused');
  });

  it('treats timeouts, server errors and anything else as unknown', () => {
    expect(classifyDiscordError(apiError(408))).toBe('unknown');
    expect(classifyDiscordError(apiError(500))).toBe('unknown');
    expect(classifyDiscordError(apiError(503))).toBe('unknown');
    expect(classifyDiscordError(new HTTPError(503, 'Unavailable', 'PUT', '/test', {}))).toBe(
      'unknown',
    );
    expect(classifyDiscordError(new Error('Connection reset'))).toBe('unknown');
    expect(classifyDiscordError(undefined)).toBe('unknown');
  });

  it('is refused exactly for 4xx Discord API errors other than 408', async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 100, max: 599 }), (status) => {
        const expected = status >= 400 && status < 500 && status !== 408 ? 'refused' : 'unknown';
        expect(classifyDiscordError(apiError(status))).toBe(expected);
      }),
    );
  });
});
