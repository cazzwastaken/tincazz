import { container } from '@sapphire/framework';
import { afterEach, describe, expect, it } from 'vitest';
import {
  defaultPrefix,
  guildPrefix,
  parsePrefix,
  prefixRules,
  setStoredPrefix,
  storedPrefix,
} from '../src/features/settings/prefix.js';
import { testDatabase } from './support/db.js';

describe('parsePrefix', () => {
  it('accepts symbols, letters and digits that end in a symbol', () => {
    for (const prefix of ['!', '!!', 't!', 'tc.', '$', 'b0t-', '[{]', '^^']) {
      expect(parsePrefix(prefix, '?'), prefix).toEqual({ ok: true, prefix });
    }
  });

  it('trims the input', () => {
    expect(parsePrefix('  !  ', '?')).toEqual({ ok: true, prefix: '!' });
  });

  it('stores nothing for the default', () => {
    expect(parsePrefix('?', '?')).toEqual({ ok: true, prefix: null });
    expect(parsePrefix(' ! ', '!')).toEqual({ ok: true, prefix: null });
  });

  it('refuses empty, long, spaced and word prefixes', () => {
    expect(parsePrefix('', '?')).toMatchObject({ ok: false, error: /Give a prefix/ });
    expect(parsePrefix('   ', '?')).toMatchObject({ ok: false, error: /Give a prefix/ });
    expect(parsePrefix('!!!!!!', '?')).toMatchObject({ ok: false, error: /too long/ });
    expect(parsePrefix('! !', '?')).toMatchObject({ ok: false, error: /spaces/ });
    expect(parsePrefix('tc', '?')).toMatchObject({ ok: false, error: /end in a symbol/ });
    expect(parsePrefix('!a', '?')).toMatchObject({ ok: false, error: /end in a symbol/ });
  });

  it('refuses characters that clash with slash commands, mentions and formatting', () => {
    for (const prefix of [
      '/',
      '@',
      '#',
      '<',
      '>',
      '`',
      '\\',
      '*',
      '_',
      '~',
      '|',
      '"',
      "'",
      'é!',
      '🎲',
    ]) {
      expect(parsePrefix(prefix, '?'), prefix).toMatchObject({
        ok: false,
        error: /can't use|end in a symbol/,
      });
    }
  });

  it('explains the rule in every refusal', () => {
    const refused = parsePrefix('/', '?');
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.error).toContain(`1 to ${prefixRules.maxLength} characters`);
      expect(refused.error).toContain('ending in a symbol');
    }
  });
});

describe('the prefix store', () => {
  it('sets, reads and clears a server prefix, returning the previous one', () => {
    const db = testDatabase();
    expect(storedPrefix(db, 'g1')).toBeUndefined();
    expect(setStoredPrefix(db, 'g1', '!', 1)).toBeUndefined();
    expect(storedPrefix(db, 'g1')).toBe('!');
    expect(setStoredPrefix(db, 'g1', 't!', 2)).toBe('!');
    expect(storedPrefix(db, 'g2')).toBeUndefined();
    expect(setStoredPrefix(db, 'g1', null, 3)).toBe('t!');
    expect(storedPrefix(db, 'g1')).toBeUndefined();
  });

  it('resolves the server prefix, else the default', () => {
    const db = testDatabase();
    setStoredPrefix(db, 'g1', '!', 1);
    expect(guildPrefix(db, 'g1', '?')).toBe('!');
    expect(guildPrefix(db, 'g2', '?')).toBe('?');
    expect(guildPrefix(db, null, '?')).toBe('?');
    expect(guildPrefix(undefined, 'g1', '?')).toBe('?');
  });
});

describe('defaultPrefix', () => {
  const original = container.client;
  afterEach(() => {
    container.client = original;
  });

  it('uses the client default: a string, the first of an array, or ? without one', () => {
    const client = (defaultPrefix: unknown) => {
      container.client = { options: { defaultPrefix } } as never;
    };
    client('!');
    expect(defaultPrefix()).toBe('!');
    client(['$', '!']);
    expect(defaultPrefix()).toBe('$');
    client(undefined);
    expect(defaultPrefix()).toBe('?');
    container.client = undefined as never;
    expect(defaultPrefix()).toBe('?');
  });
});
