import { container } from '@sapphire/framework';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import { jobRuns } from '../src/db/schema.js';
import {
  addAlwaysRole,
  alwaysRoleJob,
  startRoleRun,
  whenRunsIdle,
} from '../src/features/roles/index.js';
import { startJobs } from '../src/features/scheduler/index.js';
import { setLogChannel } from '../src/features/settings/store.js';
import { testEnv } from './support/env.js';
import { resetRoleWorld, roleGuild, settle } from './support/roles.js';

let client: ReturnType<typeof createClient>;
let send: ReturnType<typeof resetRoleWorld>;
let guildSeq = 300;
let guildId: string;
let world: ReturnType<typeof roleGuild>;

beforeAll(() => {
  client = createClient(testEnv);
});

beforeEach(() => {
  guildId = String(guildSeq++);
  send = resetRoleWorld(client, guildId);
  world = roleGuild(guildId);
  addAlwaysRole(container.db, guildId, '10', 1);
});

const sweep = async (...worlds: [string, ReturnType<typeof roleGuild>][]) => {
  const cache = new Map(worlds.map(([id, w]) => [id, w.guild]));
  const done = await alwaysRoleJob.run({ guilds: { cache } } as never, 1);
  await settle();
  return done;
};
const cards = () => send.mock.calls.map((call) => JSON.stringify(call[0]));

describe('alwaysRoleJob', () => {
  it('is the hourly always-roles job', () => {
    expect(alwaysRoleJob).toMatchObject({ name: 'always-roles', everyMs: 3_300_000 });
  });

  it('is not skipped by a tick that comes slightly early', async () => {
    const lastRunAt = Date.now() - 3_599_990;
    container.db.insert(jobRuns).values({ name: alwaysRoleJob.name, lastRunAt }).run();
    const run = vi.fn(async () => true);
    const stop = startJobs({} as never, [{ ...alwaysRoleJob, run }]);
    await settle();
    stop();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('adds missing roles and logs the totals', async () => {
    const missing = world.join('1');
    const held = world.join('2', { held: ['10'] });
    world.join('3').roles.add.mockRejectedValue(new Error('nope'));
    world.join('4');
    expect(await sweep([guildId, world])).toBe(true);
    expect(missing.roles.add.mock.calls).toEqual([['10', 'always-role']]);
    expect(held.roles.add).not.toHaveBeenCalled();
    // The failure card and the sweep card.
    expect(cards()).toHaveLength(2);
    expect(cards().filter((c) => !c.includes('Always-role failed'))).toHaveLength(1);
  });

  it('logs no sweep when every add failed', async () => {
    world.join('1').roles.add.mockRejectedValue(new Error('nope'));
    expect(await sweep([guildId, world])).toBe(true);
    expect(cards()).toHaveLength(1);
    expect(cards()[0]).toContain('Always-role failed');
  });

  it('is silent when nothing changed', async () => {
    world.join('1', { held: ['10'] });
    expect(await sweep([guildId, world])).toBe(true);
    expect(send).not.toHaveBeenCalled();
  });

  it('skips a guild with an active run', async () => {
    const member = world.join('1');
    startRoleRun({
      guild: world.guild,
      roleId: '12',
      action: 'add',
      target: 'both',
      retro: false,
    });
    expect(
      await alwaysRoleJob.run({ guilds: { cache: new Map([[guildId, world.guild]]) } } as never, 1),
    ).toBe(true);
    await whenRunsIdle(guildId);
    expect(world.fetch).toHaveBeenCalledTimes(1);
    expect(member.roles.add.mock.calls.map((call) => call[0])).toEqual(['12']);
  });

  it('continues past a failing guild and reports it unfinished', async () => {
    const otherId = String(guildSeq++);
    const other = roleGuild(otherId);
    addAlwaysRole(container.db, otherId, '10', 1);
    setLogChannel(container.db, otherId, 'mod', '50', 1);
    setLogChannel(container.db, otherId, 'config', '50', 1);
    const member = other.join('1');
    world.fetch.mockRejectedValue(new Error('timeout'));
    expect(await sweep([guildId, world], [otherId, other])).toBe(false);
    expect(member.roles.add).toHaveBeenCalledTimes(1);
  });
});
