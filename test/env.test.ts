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

  it('leaves the AI chat variables unset by default and treats empty values as unset', () => {
    const env = parseEnv({
      DISCORD_TOKEN: 'abc',
      REFUSELESS_API_KEY: '',
      AI_CHAT_MODEL: '',
      AI_CHAT_DAILY_BUDGET_USD: '',
    });
    expect(env.REFUSELESS_API_KEY).toBeUndefined();
    expect(env.AI_CHAT_MODEL).toBeUndefined();
    expect(env.AI_CHAT_DAILY_BUDGET_USD).toBeUndefined();
  });

  it('reads the AI chat variables', () => {
    const env = parseEnv({
      DISCORD_TOKEN: 'abc',
      REFUSELESS_API_KEY: 'key',
      AI_CHAT_MODEL: 'some-model',
      AI_CHAT_DAILY_BUDGET_USD: '0.25',
      BRAVE_SEARCH_API_KEY: 'brave',
    });
    expect(env.REFUSELESS_API_KEY).toBe('key');
    expect(env.AI_CHAT_MODEL).toBe('some-model');
    expect(env.AI_CHAT_DAILY_BUDGET_USD).toBe(0.25);
    expect(env.BRAVE_SEARCH_API_KEY).toBe('brave');
  });

  it('leaves the search key unset, including when it is empty', () => {
    expect(parseEnv({ DISCORD_TOKEN: 'abc' }).BRAVE_SEARCH_API_KEY).toBeUndefined();
    expect(parseEnv({ DISCORD_TOKEN: 'abc', BRAVE_SEARCH_API_KEY: '' }).BRAVE_SEARCH_API_KEY).toBe(
      undefined,
    );
  });

  it.each(['abc', '-1', '0', '5000', 'NaN'])('rejects the AI chat budget %s', (value) => {
    expect(() => parseEnv({ DISCORD_TOKEN: 'abc', AI_CHAT_DAILY_BUDGET_USD: value })).toThrow(
      /AI_CHAT_DAILY_BUDGET_USD/,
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
