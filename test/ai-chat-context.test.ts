import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { formatScene } from '../src/features/ai-chat/index.js';

const at = Date.UTC(2026, 11, 10, 11, 52);

describe('formatScene', () => {
  it('names the server, the channel, the asker and the time', () => {
    expect(
      formatScene({
        guild: { name: 'Foo' },
        channel: { name: 'general', isThread: () => false },
        author: { id: '1', username: 'abusive', displayName: 'Abusive' },
        now: at,
      }),
    ).toBe(
      'Where: the server "Foo", the channel #general.\nWho: Abusive (user ID 1).\nWhen: Thu, 10 Dec 2026 11:52:00 GMT.',
    );
  });

  it('names the guild ID, with or without a cached name', () => {
    expect(
      formatScene({
        guild: { id: '42', name: 'Foo' },
        channel: { isThread: () => false },
        author: { id: '1' },
        now: at,
      }),
    ).toContain('Where: the server "Foo" (guild ID 42).');
    expect(
      formatScene({
        guild: { id: '42' },
        channel: { isThread: () => false },
        author: { id: '1' },
        now: at,
      }),
    ).toContain('Where: the server (guild ID 42).');
  });

  it('marks a thread as one', () => {
    expect(
      formatScene({ channel: { name: 'x', isThread: () => true }, author: { id: '1' }, now: at }),
    ).toContain('the channel #x (a thread)');
  });

  it('falls back to the username, then to the id', () => {
    expect(
      formatScene({
        channel: { isThread: () => false },
        author: { id: '1', username: 'abusive' },
        now: at,
      }),
    ).toContain('Who: abusive (user ID 1).');
    expect(
      formatScene({ channel: { isThread: () => false }, author: { id: '1' }, now: at }),
    ).toContain('Who: 1 (user ID 1).');
  });

  it('leaves out what it does not know, and never says nothing', () => {
    const scene = formatScene({ channel: { isThread: () => false }, author: { id: '9' }, now: at });
    expect(scene).not.toContain('Where:');
    expect(scene).toContain('When: ');
    expect(
      formatScene({
        guild: null,
        channel: { isThread: () => false },
        author: { id: '9' },
        now: at,
      }),
    ).toBe(scene);
  });

  it('strips control, bidi and zero-width characters from a name', () => {
    const scene = formatScene({
      guild: { name: 'a\u202Eb\u200Bc\u0000d' },
      channel: { name: 'x\ry', isThread: () => false },
      author: { id: '1' },
      now: at,
    });
    expect(scene.split('\n')[0]).toBe('Where: the server "abc d", the channel #x y.');
  });

  it('keeps a name on one line and short', () => {
    const scene = formatScene({
      guild: { name: 'a\nb'.repeat(200) },
      channel: { name: '  x  ', isThread: () => false },
      author: { id: '1' },
      now: at,
    });
    const first = scene.split('\n')[0] ?? '';
    expect(first).not.toContain('\n');
    expect(first).toContain('the channel #x.');
    expect(Array.from(first).length).toBeLessThan(200);
  });
});

describe('formatScene names (property)', () => {
  it('keeps every name on one short line without control or invisible characters', async () => {
    const text = fc.string({ unit: 'binary', maxLength: 300 });
    await fc.assert(
      fc.property(text, text, text, (guild, channel, display) => {
        const lines = formatScene({
          guild: { name: guild },
          channel: { name: channel, isThread: () => false },
          author: { id: '1', displayName: display },
          now: at,
        }).split('\n');
        expect(lines).toHaveLength(lines.filter((line) => /^(Where|Who|When): /.test(line)).length);
        for (const line of lines) expect(line).not.toMatch(/[\p{Cc}\p{Cf}]/u);
        for (const line of lines.slice(0, 2)) {
          expect(Array.from(line).length).toBeLessThanOrEqual(80 * 2 + 80);
        }
      }),
    );
  });
});
