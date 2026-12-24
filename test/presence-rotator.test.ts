import { container } from '@sapphire/framework';
import { ActivityType } from 'discord.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDatabase } from '../src/db/index.js';
import { presence, startPresence } from '../src/features/presence/index.js';

function stubClient() {
  const setPresence = vi.fn();
  const client = {
    user: { setPresence },
    guilds: { cache: { size: 1 } },
  };
  return { client: client as never, setPresence };
}

beforeEach(() => {
  vi.useFakeTimers();
  container.logger = { warn: vi.fn() } as never;
  container.db = openDatabase(':memory:');
});

afterEach(() => {
  vi.useRealTimers();
});

describe('startPresence', () => {
  it('shows the server count right away', async () => {
    const { client, setPresence } = stubClient();
    const stop = startPresence(client);
    await vi.advanceTimersByTimeAsync(0);
    expect(setPresence).toHaveBeenCalledWith({
      status: 'online',
      activities: [{ name: '1 server', type: ActivityType.Watching }],
    });
    stop();
  });

  it('moves to the next status on every interval', async () => {
    const { client, setPresence } = stubClient();
    const stop = startPresence(client);
    await vi.advanceTimersByTimeAsync(presence.rotateEveryMs);
    expect(setPresence).toHaveBeenLastCalledWith({
      status: 'online',
      activities: [{ name: '/help for commands', type: ActivityType.Playing }],
    });
    stop();
  });

  it('stops rotating once stopped', async () => {
    const { client, setPresence } = stubClient();
    const stop = startPresence(client);
    await vi.advanceTimersByTimeAsync(0);
    stop();
    setPresence.mockClear();
    await vi.advanceTimersByTimeAsync(presence.rotateEveryMs * 3);
    expect(setPresence).not.toHaveBeenCalled();
  });

  it('survives a failing update', async () => {
    const { client, setPresence } = stubClient();
    setPresence.mockImplementation(() => {
      throw new Error('gateway down');
    });
    const stop = startPresence(client);
    await vi.advanceTimersByTimeAsync(presence.rotateEveryMs);
    expect(container.logger.warn).toHaveBeenCalledWith(expect.stringContaining('gateway down'));
    stop();
  });

  it('counts the spins once per refresh time, not on every rotation', async () => {
    const { client } = stubClient();
    const prepare = vi.spyOn(container.db.$client, 'prepare');
    const stop = startPresence(client);
    await vi.advanceTimersByTimeAsync(presence.spinsRefreshMs - presence.rotateEveryMs);
    expect(prepare).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(presence.rotateEveryMs);
    expect(prepare).toHaveBeenCalledTimes(2);
    stop();
  });
});
