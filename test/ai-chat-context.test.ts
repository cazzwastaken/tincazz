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
