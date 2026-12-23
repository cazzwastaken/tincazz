import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { parseEnv } from '../src/config/env.js';

describe('parseEnv', () => {
  it('applies defaults when only the token is set', () => {
    expect(parseEnv({ DISCORD_TOKEN: 'abc' })).toEqual({
      DISCORD_TOKEN: 'abc',
      COMMAND_PREFIX: '?',
      LOG_LEVEL: 'info',
      DATABASE_PATH: './data/tincazz.db',
    });
  });

  it('treats empty optional values as unset', () => {
    const env = parseEnv({ DISCORD_TOKEN: 'abc', DEV_GUILD_ID: '', DATABASE_PATH: '' });
    expect(env.DEV_GUILD_ID).toBeUndefined();
    expect(env.DATABASE_PATH).toBe('./data/tincazz.db');
  });

  it('defaults an empty prefix and log level instead of refusing to start', () => {
    const env = parseEnv({ DISCORD_TOKEN: 'abc', COMMAND_PREFIX: '', LOG_LEVEL: '' });
    expect(env.COMMAND_PREFIX).toBe('?');
    expect(env.LOG_LEVEL).toBe('info');
  });

  it('trims the prefix and rejects one made only of spaces', () => {
    expect(parseEnv({ DISCORD_TOKEN: 'abc', COMMAND_PREFIX: ' ! ' }).COMMAND_PREFIX).toBe('!');
    expect(() => parseEnv({ DISCORD_TOKEN: 'abc', COMMAND_PREFIX: '   ' })).toThrow(
      /COMMAND_PREFIX/,
    );
  });

  it('accepts a guild ID', () => {
    expect(
      parseEnv({ DISCORD_TOKEN: 'abc', DEV_GUILD_ID: '123456789012345678' }).DEV_GUILD_ID,
    ).toBe('123456789012345678');
  });

  it('rejects a guild ID that is not a snowflake', () => {
    expect(() => parseEnv({ DISCORD_TOKEN: 'abc', DEV_GUILD_ID: 'my-server' })).toThrow(
      /DEV_GUILD_ID must be a server ID/,
    );
  });

  it('ignores the old GUILD_ID name', () => {
    const env = parseEnv({ DISCORD_TOKEN: 'abc', GUILD_ID: '123456789012345678' });
    expect(env.DEV_GUILD_ID).toBeUndefined();
    expect(env).not.toHaveProperty('GUILD_ID');
  });

  it('leaves the AI chat key unset by default and treats an empty value as unset', () => {
    expect(
      parseEnv({ DISCORD_TOKEN: 'abc', REFUSELESS_API_KEY: '' }).REFUSELESS_API_KEY,
    ).toBeUndefined();
    expect(parseEnv({ DISCORD_TOKEN: 'abc', REFUSELESS_API_KEY: 'key' }).REFUSELESS_API_KEY).toBe(
      'key',
    );
  });

  it.each(['AI_CHAT_VISION', 'AI_CHAT_STREAM', 'AI_CHAT_MODEL', 'AI_CHAT_DAILY_BUDGET_USD'])(
    'ignores a leftover %s from an older .env',
    (name) => {
      expect(parseEnv({ DISCORD_TOKEN: 'abc', [name]: 'whatever' })).not.toHaveProperty(name);
    },
  );

  it('reads the SearXNG URL, and rejects one that is not http(s)', () => {
    const env = parseEnv({ DISCORD_TOKEN: 'abc', SEARXNG_URL: 'http://searxng:8080' });
    expect(env.SEARXNG_URL).toBe('http://searxng:8080');
    expect(parseEnv({ DISCORD_TOKEN: 'abc', SEARXNG_URL: '' }).SEARXNG_URL).toBeUndefined();
    for (const value of ['searxng', 'file:///etc/passwd', 'ftp://x/']) {
      expect(() => parseEnv({ DISCORD_TOKEN: 'abc', SEARXNG_URL: value })).toThrow(/SEARXNG_URL/);
    }
  });

  it('reads IMAGE_CONCURRENCY as a whole number of 1 to 8, unset when empty', () => {
    expect(parseEnv({ DISCORD_TOKEN: 'abc' }).IMAGE_CONCURRENCY).toBeUndefined();
    expect(
      parseEnv({ DISCORD_TOKEN: 'abc', IMAGE_CONCURRENCY: '' }).IMAGE_CONCURRENCY,
    ).toBeUndefined();
    expect(parseEnv({ DISCORD_TOKEN: 'abc', IMAGE_CONCURRENCY: '1' }).IMAGE_CONCURRENCY).toBe(1);
    expect(parseEnv({ DISCORD_TOKEN: 'abc', IMAGE_CONCURRENCY: '8' }).IMAGE_CONCURRENCY).toBe(8);
    expect(parseEnv({ DISCORD_TOKEN: 'abc', IMAGE_CONCURRENCY: '02' }).IMAGE_CONCURRENCY).toBe(2);
    for (const value of ['0', '9', '1.5', 'two', '-1', '0x2', '1e0', ' 2', '2 ', '+2', '0b1']) {
      expect(() => parseEnv({ DISCORD_TOKEN: 'abc', IMAGE_CONCURRENCY: value })).toThrow(
        /IMAGE_CONCURRENCY/,
      );
    }
  });

  it('accepts IMAGE_CONCURRENCY only as plain digits worth 1 to 8', async () => {
    await fc.assert(
      fc.property(
        fc.oneof(fc.string({ maxLength: 6 }), fc.stringMatching(/^[0-9]{1,3}$/)),
        (value) => {
          const valid = /^\d+$/.test(value) && Number(value) >= 1 && Number(value) <= 8;
          const parse = () => parseEnv({ DISCORD_TOKEN: 'abc', IMAGE_CONCURRENCY: value });
          if (value === '') expect(parse().IMAGE_CONCURRENCY).toBeUndefined();
          else if (valid) expect(parse().IMAGE_CONCURRENCY).toBe(Number(value));
          else expect(parse).toThrow(/IMAGE_CONCURRENCY/);
        },
      ),
    );
  });

  it('rejects a missing token', () => {
    expect(() => parseEnv({})).toThrow(/DISCORD_TOKEN/);
  });

  it('rejects an unknown log level', () => {
    expect(() => parseEnv({ DISCORD_TOKEN: 'abc', LOG_LEVEL: 'loud' })).toThrow(/LOG_LEVEL/);
  });

  it('treats an empty token as missing', () => {
    expect(() => parseEnv({ DISCORD_TOKEN: '' })).toThrow(/DISCORD_TOKEN/);
  });
});
