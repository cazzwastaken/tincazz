import { container } from '@sapphire/framework';
import {
  DiscordAPIError,
  PermissionFlagsBits,
  PermissionsBitField,
  REST,
  type RESTOptions,
  Routes,
} from 'discord.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { openDatabase } from '../src/db/index.js';
import {
  claimHoneypotRename,
  createHoneypotRotationJob,
  forgetUnconfirmedRenames,
  honeypotConfig,
  honeypotNames,
  honeypotNaming,
  renameChannel,
  rotateHoneypotName,
  setHoneypot,
  setHoneypotRotation,
} from '../src/features/honeypot/index.js';
import type { ConfigEvent } from '../src/features/logs/index.js';
import { ModerationDispatchRefused, moderationRequest } from '../src/features/moderation/rest.js';
import { setLogChannel } from '../src/features/settings/index.js';

const renameBits = PermissionFlagsBits.ViewChannel | PermissionFlagsBits.ManageChannels;

function channel(id: string, bits = renameBits, name = 'do-not-post') {
  return {
    id,
    name,
    permissionsFor: () => new PermissionsBitField(bits),
    setName: vi.fn(async (name: string, _reason?: string) => ({ name })),
  };
}

const me = {} as never;
let log: ReturnType<typeof vi.fn<(guildId: string, event: ConfigEvent) => void>>;

beforeEach(() => {
  container.db = openDatabase(':memory:');
  container.logger = { warn: vi.fn(), info: vi.fn(), error: vi.fn() } as never;
  log = vi.fn<(guildId: string, event: ConfigEvent) => void>();
  setHoneypot(container.db, '2', '70', 'card-1', 1);
  setHoneypotRotation(container.db, '2', 'daily', 1);
  forgetUnconfirmedRenames();
});

const apiError = (status: number) =>
  new DiscordAPIError(
    { code: 50013, message: 'Missing Permissions' },
    50013,
    status,
    'PATCH',
    '/x',
    {},
  );

describe('renameChannel', () => {
  it('tells a rename, a rate limit, a refusal and an unconfirmed request apart', async () => {
    const c = channel('70');
    expect(await renameChannel(c, 'quiet-zone', 'why')).toEqual({
      outcome: 'renamed',
      name: 'quiet-zone',
    });
    expect(c.setName).toHaveBeenCalledWith('quiet-zone', 'why');
    c.setName.mockRejectedValueOnce(new ModerationDispatchRefused('limited'));
    expect(await renameChannel(c, 'x', 'why')).toEqual({ outcome: 'rate-limited' });
    c.setName.mockRejectedValueOnce(apiError(403));
    expect(await renameChannel(c, 'x', 'why')).toEqual({ outcome: 'refused' });
    c.setName.mockRejectedValueOnce(new Error('socket hang up'));
    expect(await renameChannel(c, 'x', 'why')).toEqual({ outcome: 'unknown' });
    // The name Discord saved wins over the one asked for.
    c.setName.mockResolvedValueOnce({ name: 'quiet-zone-2' });
    expect(await renameChannel(c, 'quiet-zone', 'why')).toEqual({
      outcome: 'renamed',
      name: 'quiet-zone-2',
    });
  });

  it('does not wait out a rename rate limit or retry it', async () => {
    const transport = vi.fn<RESTOptions['makeRequest']>();
    const rest = new REST({ makeRequest: moderationRequest(transport), offset: 0 }).setToken('t');
    // Discord's channel rename limit answers with minutes to wait.
    transport.mockResolvedValueOnce(
      new Response(JSON.stringify({ retry_after: 540 }), {
        status: 429,
        headers: { 'Retry-After': '540', 'Content-Type': 'application/json' },
      }),
    );
    const route = Routes.channel('100000000000000070');
    const started = Date.now();
    const outcome = await renameChannel(
      {
        setName: async (name) => (await rest.patch(route, { body: { name } })) as { name: string },
      },
      'quiet-zone',
      'why',
    );
    expect(outcome).toEqual({ outcome: 'rate-limited' });
    expect(transport).toHaveBeenCalledOnce();
    expect(Date.now() - started).toBeLessThan(5_000);
  });
});

describe('rotateHoneypotName', () => {
  const deps = (now: number, random = () => 0) => ({ db: container.db, now, random, log });

  it('renames to a listed name other than the current one', async () => {
    const c = channel('70', renameBits, honeypotNames[0]);
    expect(await rotateHoneypotName('2', c, me, deps(1_000))).toBe('renamed');
    expect(c.setName).toHaveBeenCalledWith(honeypotNames[1], honeypotConfig.rotationReason);
    expect(honeypotNaming(container.db, '2').renamedAt).toBe(1_000);
    expect(log).not.toHaveBeenCalled();
  });

  it('alerts once while it lacks Manage Channels, and again after a rename worked', async () => {
    const blocked = channel('70', PermissionFlagsBits.ViewChannel);
    expect(await rotateHoneypotName('2', blocked, me, deps(1_000))).toBe('blocked');
    expect(await rotateHoneypotName('2', blocked, me, deps(90_000_000))).toBe('blocked');
    expect(blocked.setName).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledOnce();
    expect(log).toHaveBeenCalledWith('2', {
      type: 'honeypot_rotation_blocked',
      channelId: '70',
      reason: 'I need View Channel and Manage Channels in <#70> to rename it.',
    });
    expect(await rotateHoneypotName('2', channel('70'), me, deps(200_000_000))).toBe('renamed');
    const refused = channel('70');
    refused.setName.mockRejectedValue(apiError(403));
    expect(await rotateHoneypotName('2', refused, me, deps(400_000_000))).toBe('refused');
    // Nothing changed, so the claim goes back and the next hourly run tries again.
    expect(honeypotNaming(container.db, '2')).toMatchObject({
      renamedAt: 200_000_000,
      blocked: true,
    });
    expect(log).toHaveBeenCalledTimes(2);
    expect(log).toHaveBeenLastCalledWith(
      '2',
      expect.objectContaining({ reason: 'Discord refused the rename.' }),
    );
  });

  it('gives back the claim after a rate limit, a refusal or an unconfirmed rename', async () => {
    claimHoneypotRename(container.db, '2', 10, 0);
    const limited = channel('70');
    limited.setName.mockRejectedValue(new ModerationDispatchRefused('limited'));
    expect(await rotateHoneypotName('2', limited, me, deps(1_000_000))).toBe('rate-limited');
    expect(honeypotNaming(container.db, '2').renamedAt).toBe(10);
    // The claim is also the rotation's clock: kept, one timeout would put the next try a day (or
    // a week) away.
    const silent = channel('70');
    silent.setName.mockRejectedValue(new Error('socket hang up'));
    expect(await rotateHoneypotName('2', silent, me, deps(2_000_000))).toBe('unknown');
    expect(honeypotNaming(container.db, '2').renamedAt).toBe(10);
    expect(log).not.toHaveBeenCalled();
  });

  it('alerts once after enough unconfirmed renames in a row, and starts over after one works', async () => {
    const silent = channel('70');
    silent.setName.mockRejectedValue(new Error('socket hang up'));
    const limit = honeypotConfig.unconfirmedRenamesBeforeAlert;
    let now = 1_000_000;
    const next = () => {
      now += honeypotConfig.renameCooldownMs;
      return deps(now);
    };
    for (let i = 1; i < limit; i++) {
      expect(await rotateHoneypotName('2', silent, me, next())).toBe('unknown');
    }
    expect(log).not.toHaveBeenCalled();
    expect(await rotateHoneypotName('2', silent, me, next())).toBe('unknown');
    expect(log).toHaveBeenCalledOnce();
    expect(log).toHaveBeenCalledWith('2', {
      type: 'honeypot_rotation_blocked',
      channelId: '70',
      reason: expect.stringContaining(`last ${limit} scheduled renames`),
    });
    expect(honeypotNaming(container.db, '2').blocked).toBe(true);
    // the same episode: no second card
    expect(await rotateHoneypotName('2', silent, me, next())).toBe('unknown');
    expect(log).toHaveBeenCalledOnce();
    // a rename that works ends the episode and the streak
    expect(await rotateHoneypotName('2', channel('70'), me, next())).toBe('renamed');
    expect(honeypotNaming(container.db, '2').blocked).toBe(false);
    for (let i = 1; i < limit; i++) {
      expect(await rotateHoneypotName('2', silent, me, next())).toBe('unknown');
    }
    expect(log).toHaveBeenCalledOnce();
    expect(await rotateHoneypotName('2', silent, me, next())).toBe('unknown');
    expect(log).toHaveBeenCalledTimes(2);
  });

  it('starts the streak over after a rate limit, a refusal or a blocked run', async () => {
    const silent = channel('70');
    silent.setName.mockRejectedValue(new Error('socket hang up'));
    const answered = (error: Error) => {
      const c = channel('70');
      c.setName.mockRejectedValue(error);
      return c;
    };
    const blocked = channel('70', PermissionFlagsBits.ViewChannel);
    const limit = honeypotConfig.unconfirmedRenamesBeforeAlert;
    let now = 1_000_000;
    const next = () => {
      now += honeypotConfig.renameCooldownMs;
      return deps(now);
    };
    for (const [breaker, outcome] of [
      [answered(new ModerationDispatchRefused('limited')), 'rate-limited'],
      [answered(apiError(403)), 'refused'],
      [blocked, 'blocked'],
    ] as const) {
      for (let i = 1; i < limit; i++) {
        expect(await rotateHoneypotName('2', silent, me, next())).toBe('unknown');
      }
      expect(await rotateHoneypotName('2', breaker, me, next())).toBe(outcome);
    }
    for (let i = 1; i < limit; i++) {
      expect(await rotateHoneypotName('2', silent, me, next())).toBe('unknown');
    }
    const reasons = log.mock.calls.map(([, event]) => ('reason' in event ? event.reason : ''));
    expect(reasons.some((reason) => reason.includes('scheduled renames'))).toBe(false);
  });

  it('counts unconfirmed renames per server', async () => {
    setHoneypot(container.db, '3', '71', 'card-2', 1);
    setHoneypotRotation(container.db, '3', 'daily', 1);
    const limit = honeypotConfig.unconfirmedRenamesBeforeAlert;
    let now = 1_000_000;
    for (let i = 1; i < limit; i++) {
      now += honeypotConfig.renameCooldownMs;
      for (const [guildId, channelId] of [
        ['2', '70'],
        ['3', '71'],
      ] as const) {
        const silent = channel(channelId);
        silent.setName.mockRejectedValue(new Error('socket hang up'));
        expect(await rotateHoneypotName(guildId, silent, me, deps(now))).toBe('unknown');
      }
    }
    expect(log).not.toHaveBeenCalled();
  });

  it('never renames twice within the cooldown', async () => {
    claimHoneypotRename(container.db, '2', 1_000, 0);
    const c = channel('70');
    const soon = 1_000 + honeypotConfig.renameCooldownMs - 1;
    expect(await rotateHoneypotName('2', c, me, deps(soon))).toBe('cooling-down');
    expect(c.setName).not.toHaveBeenCalled();
  });
});

describe('the rotation job', () => {
  function client(guilds: Record<string, ReturnType<typeof channel> | undefined>) {
    const cache = new Map(
      Object.entries(guilds).map(([guildId, c]) => [
        guildId,
        {
          id: guildId,
          members: { me: {} },
          channels: { cache: new Map(c ? [[c.id, c]] : []) },
        },
      ]),
    );
    return { guilds: { cache } } as never;
  }

  it('renames each due server once, a pause apart, and skips the rest', async () => {
    setHoneypot(container.db, '3', '71', 'card-2', 1);
    setHoneypotRotation(container.db, '3', 'weekly', 1);
    setHoneypot(container.db, '4', '72', 'card-3', 1);
    setHoneypotRotation(container.db, '4', 'daily', 1);
    setHoneypot(container.db, '5', '73', 'card-4', 1);
    const now = 10 * 86_400_000;
    // Server 3 was renamed yesterday, so its weekly rename is not due.
    claimHoneypotRename(container.db, '3', now - 86_400_000, 0);
    const c2 = channel('70');
    const c3 = channel('71');
    const c5 = channel('73');
    let clock = now;
    const job = createHoneypotRotationJob({ random: () => 0.5, staggerMs: 1, clock: () => clock });
    // Server 4 is rotating but the bot left it (not cached); server 5 does not rotate.
    expect(await job.run(client({ '2': c2, '3': c3, '5': c5 }), now)).toBe(true);
    expect(c2.setName).toHaveBeenCalledOnce();
    expect(c3.setName).not.toHaveBeenCalled();
    expect(c5.setName).not.toHaveBeenCalled();
    expect(honeypotNaming(container.db, '4').renamedAt).toBeUndefined();
    // The next hourly run finds nothing due.
    clock = now + 3_600_000;
    expect(await job.run(client({ '2': c2 }), clock)).toBe(true);
    expect(c2.setName).toHaveBeenCalledOnce();
  });

  it('reads each server again after the pause, so staff changes during it win', async () => {
    for (const id of ['3', '4', '6']) {
      setHoneypot(container.db, id, `7${id}`, `card-${id}`, 1);
      setHoneypotRotation(container.db, id, 'daily', 1);
    }
    const start = 10 * 86_400_000;
    let clock = start;
    const c2 = channel('70');
    const c3 = channel('73');
    const c4 = channel('74');
    const c6 = channel('76');
    // During the pause after server 2: time passes, staff stop server 3's rotation and rename
    // server 4 by hand. Server 6 is untouched.
    const realTimeout = globalThis.setTimeout;
    const timeout = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((
      fn: () => void,
      ms: number,
    ) => {
      if (ms === 1) {
        clock += 5_000;
        setHoneypotRotation(container.db, '3', 'off', clock);
        claimHoneypotRename(container.db, '4', clock, 0);
      }
      return realTimeout(fn, ms);
    }) as never);
    const job = createHoneypotRotationJob({ staggerMs: 1, clock: () => clock });
    await job.run(client({ '2': c2, '3': c3, '4': c4, '6': c6 }), start);
    timeout.mockRestore();
    expect(c2.setName).toHaveBeenCalledOnce();
    expect(c3.setName).not.toHaveBeenCalled();
    expect(c4.setName).not.toHaveBeenCalled();
    expect(c6.setName).toHaveBeenCalledOnce();
    // Each claim carries the time of its own request, not the tick's.
    expect(honeypotNaming(container.db, '2').renamedAt).toBe(start);
    expect(honeypotNaming(container.db, '6').renamedAt).toBe(start + 5_000);
  });

  it('pauses only after a server that sent Discord a request', async () => {
    for (const id of ['3', '4']) {
      setHoneypot(container.db, id, `7${id}`, `card-${id}`, 1);
      setHoneypotRotation(container.db, id, 'daily', 1);
    }
    const blocked = channel('70', PermissionFlagsBits.ViewChannel);
    const c3 = channel('73');
    const c4 = channel('74');
    const timeout = vi.spyOn(globalThis, 'setTimeout');
    const job = createHoneypotRotationJob({ staggerMs: 1, clock: () => 10 * 86_400_000 });
    await job.run(client({ '2': blocked, '3': c3, '4': c4 }), 0);
    expect(c3.setName).toHaveBeenCalledOnce();
    expect(c4.setName).toHaveBeenCalledOnce();
    // Server 2 sent nothing, so the only pause is between servers 3 and 4.
    expect(timeout.mock.calls.filter(([, ms]) => ms === 1)).toHaveLength(1);
    timeout.mockRestore();
  });

  it('tries an unconfirmed weekly rename again the next hour, not a week later', async () => {
    setHoneypotRotation(container.db, '2', 'weekly', 1);
    const now = 30 * 86_400_000;
    const c2 = channel('70');
    c2.setName.mockRejectedValueOnce(new Error('socket hang up'));
    const job = createHoneypotRotationJob({ staggerMs: 1, clock: () => now });
    await job.run(client({ '2': c2 }), now);
    expect(c2.setName).toHaveBeenCalledOnce();
    const later = createHoneypotRotationJob({ staggerMs: 1, clock: () => now + 3_600_000 });
    await later.run(client({ '2': c2 }), now + 3_600_000);
    expect(c2.setName).toHaveBeenCalledTimes(2);
    expect(honeypotNaming(container.db, '2').renamedAt).toBe(now + 3_600_000);
  });

  it('alerts once when a rotating honeypot channel is missing from a cached server', async () => {
    const sent: unknown[] = [];
    const logChannel = {
      id: '60',
      isSendable: () => true,
      send: vi.fn(async (m: unknown) => sent.push(m)),
    };
    container.client = { channels: { cache: new Map([['60', logChannel]]) } } as never;
    setLogChannel(container.db, '2', 'config', '60', 1);
    const job = createHoneypotRotationJob({ staggerMs: 1, clock: () => 10 * 86_400_000 });
    // Server 2 is cached without its honeypot channel (deleted while the bot was offline).
    expect(await job.run(client({ '2': undefined }), 0)).toBe(true);
    expect(await job.run(client({ '2': undefined }), 0)).toBe(true);
    expect(honeypotNaming(container.db, '2').blocked).toBe(true);
    await vi.waitFor(() => expect(logChannel.send).toHaveBeenCalledOnce());
    expect(JSON.stringify(sent)).toContain("I can't find <#70>");
    // A server the bot isn't in (not cached), or one in an outage, is not alerted.
    setHoneypot(container.db, '3', '71', 'card-2', 1);
    setHoneypotRotation(container.db, '3', 'daily', 1);
    setHoneypot(container.db, '4', '72', 'card-3', 1);
    setHoneypotRotation(container.db, '4', 'daily', 1);
    const outage = client({ '4': undefined }) as { guilds: { cache: Map<string, object> } };
    Object.assign(outage.guilds.cache.get('4') as object, { available: false });
    await job.run(outage as never, 0);
    expect(honeypotNaming(container.db, '3').blocked).toBe(false);
    expect(honeypotNaming(container.db, '4').blocked).toBe(false);
  });

  it('keeps going when one server throws', async () => {
    setHoneypot(container.db, '3', '71', 'card-2', 1);
    setHoneypotRotation(container.db, '3', 'daily', 1);
    const broken = channel('70');
    broken.permissionsFor = () => {
      throw new Error('boom');
    };
    const c3 = channel('71');
    const job = createHoneypotRotationJob({ staggerMs: 1, clock: () => 5 });
    expect(await job.run(client({ '2': broken, '3': c3 }), 5)).toBe(true);
    expect(c3.setName).toHaveBeenCalledOnce();
    expect(container.logger.warn).toHaveBeenCalled();
  });
});
