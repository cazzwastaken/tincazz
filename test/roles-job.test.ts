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
    expect(alwaysRoleJob).toMatchObject({ name: 'always-roles', everyMs: 3_600_000 });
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
    world.list.mockRejectedValue(new Error('timeout'));
    expect(await sweep([guildId, world], [otherId, other])).toBe(false);
    expect(member.roles.add).toHaveBeenCalledTimes(1);
  });

  it('lists members over REST without caching, never the whole roster over the gateway', async () => {
    world.join('1');
    expect(await sweep([guildId, world])).toBe(true);
    expect(world.fetch).not.toHaveBeenCalled();
    expect(world.list.mock.calls).toEqual([[{ limit: 1000, after: '0', cache: false }]]);
  });

  it('walks every page of a large server, after the highest ID of the page before', async () => {
    for (let id = 1; id <= 2001; id++) world.join(String(id), { held: ['10'] });
    const first = world.join('5000');
    const last = world.join('9000');
    expect(await sweep([guildId, world])).toBe(true);
    expect(world.list.mock.calls.map(([options]) => options.after)).toEqual(['0', '1000', '2000']);
    expect(first.roles.add.mock.calls).toEqual([['10', 'always-role']]);
    expect(last.roles.add.mock.calls).toEqual([['10', 'always-role']]);
  });

  it('reads the settings once per page, not once per member who holds every role', async () => {
    for (let id = 1; id <= 50; id++) world.join(String(id), { held: ['10'] });
    world.join('60', { bot: true });
    world.join('61', { pending: true });
    const select = vi.spyOn(container.db, 'select');
    const selectDistinct = vi.spyOn(container.db, 'selectDistinct');
    expect(await sweep([guildId, world])).toBe(true);
    // The servers with always-roles, then this server's roles for its one page.
    expect(selectDistinct).toHaveBeenCalledTimes(1);
    expect(select).toHaveBeenCalledTimes(1);
  });

  it('stops a server whose member list fails part way, keeping what it already added', async () => {
    for (let id = 1; id <= 1000; id++) world.join(String(id), { held: ['10'] });
    const early = world.join('500');
    early.roles.cache.clear();
    world.join('2000');
    world.list.mockImplementationOnce(world.list.getMockImplementation() as never);
    world.list.mockRejectedValueOnce(new Error('timeout'));
    expect(await sweep([guildId, world])).toBe(false);
    expect(early.roles.add).toHaveBeenCalledTimes(1);
  });
});
