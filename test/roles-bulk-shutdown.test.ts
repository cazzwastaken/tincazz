import { container } from '@sapphire/framework';
import { beforeAll, describe, expect, it } from 'vitest';
import { createClient } from '../src/client.js';
import {
  addAlwaysRole,
  type BulkRun,
  isRunActive,
  queueRetroRun,
  startRoleRun,
  stoppedByRestart,
  whenRunsIdle,
} from '../src/features/roles/index.js';
import { setLogChannel } from '../src/features/settings/store.js';
import { createShutdown, stopTimers } from '../src/shutdown.js';
import { testEnv } from './support/env.js';
import { resetRoleWorld, roleGuild, settle } from './support/roles.js';

// A shutdown is final for the process, so this file holds the one test that begins it.
let client: ReturnType<typeof createClient>;

beforeAll(() => {
  client = createClient(testEnv);
});

const counts = (changed: number, skipped: number, failed: number) =>
  `Changed: ${changed}, skipped: ${skipped}, failed: ${failed}`;

describe('a role run when the bot shuts down', () => {
  it('stops before its next change, logs how far it got inside the drain, and can be run again', async () => {
    const guildId = '900';
    const send = resetRoleWorld(client, guildId);
    const world = roleGuild(guildId);
    const run = (over: Partial<BulkRun> = {}): BulkRun => ({
      guild: world.guild,
      roleId: '10',
      action: 'add',
      target: 'both',
      actorId: '9',
      retro: false,
      ...over,
    });
    const cards = () =>
      send.mock.calls.map((call) => JSON.stringify(call[0])).filter((c) => /finished/.test(c));

    let release = () => {};
    const inFlight = new Promise<void>((resolve) => {
      release = resolve;
    });
    const first = world.join('1');
    const second = world.join('2');
    const third = world.join('3');
    first.roles.add.mockImplementation(async () => {
      // Like Discord, the member has the role once the request is through.
      first.roles.cache.set('10', {});
    });
    second.roles.add.mockImplementation(() => inFlight);

    // A second guild is still waiting for its member list, and an always-role pass is queued.
    const slowId = '901';
    const slow = roleGuild(slowId);
    slow.fetch.mockImplementation(() => new Promise(() => {}));
    slow.join('1');
    setLogChannel(container.db, slowId, 'mod', '50', 1);
    addAlwaysRole(container.db, guildId, '12', 1);

    expect(startRoleRun(run())).toBe('started');
    expect(queueRetroRun(world.guild, '12', '9')).toBe('queued');
    expect(startRoleRun(run({ guild: slow.guild }))).toBe('started');
    await settle();
    expect(second.roles.add).toHaveBeenCalledTimes(1);

    const order: string[] = [];
    const shutdown = createShutdown({
      logger: { info: () => {}, error: () => {} },
      async stopIntake() {
        stopTimers();
        // The request in flight finishes; the run must not start another.
        release();
      },
      async close() {
        order.push(`closed after ${cards().length} cards`);
      },
      exit: (code) => order.push(`exit ${code}`),
      drainMs: 2000,
      timeoutMs: 3000,
    });
    await shutdown('SIGTERM', 0);

    // The drain waited for every run to stop and log, well inside its window.
    expect(order).toEqual(['closed after 3 cards', 'exit 0']);
    expect(third.roles.add).not.toHaveBeenCalled();
    expect(isRunActive(guildId)).toBe(false);
    expect(isRunActive(slowId)).toBe(false);
    const staff = cards().filter((text) => text.includes('Role run finished'));
    const retro = cards().filter((text) => text.includes('Always-role pass finished'));
    // The run that was changing members says how many it did; the one still waiting did none.
    expect(staff.filter((text) => text.includes(counts(2, 0, 0)))).toHaveLength(1);
    expect(staff.filter((text) => text.includes(counts(0, 0, 0)))).toHaveLength(1);
    for (const text of staff) expect(text).toContain(`Stopped: ${stoppedByRestart.staff}`);
    expect(retro).toHaveLength(1);
    expect(retro[0]).toContain(counts(0, 0, 0));
    expect(retro[0]).toContain(`Stopped: ${stoppedByRestart.retro}`);

    // A run started after the shutdown began changes nothing either.
    expect(startRoleRun(run())).toBe('started');
    await whenRunsIdle(guildId);
    expect(third.roles.add).not.toHaveBeenCalled();
  });
});
