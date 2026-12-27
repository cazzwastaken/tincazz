import { container } from '@sapphire/framework';
import { PermissionFlagsBits, RESTJSONErrorCodes } from 'discord.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { closeDatabase } from '../src/db/index.js';
import {
  beginQuarantine,
  quarantinedText,
  setAntinukeSettings,
} from '../src/features/antinuke/store.js';
import { logMod } from '../src/features/logs/index.js';
import { modLogCard } from '../src/features/logs/mod-cards.js';
import {
  raidPauseCommand,
  raidResumeCommand,
  raidStatusCommand,
} from '../src/features/raid/index.js';
import { signal } from './support/antinuke.js';
import { cardText } from './support/card.js';
import { testDatabase } from './support/db.js';
import { apiError } from './support/discord-errors.js';
import { makeUser } from './support/interaction.js';
import { modIds } from './support/moderation.js';
import { makeRaidWorld, type RaidWorld, raidInput } from './support/raid.js';

vi.mock('../src/features/logs/index.js', () => ({ logMod: vi.fn(async () => undefined) }));

const { guildId, actorId, botId } = modIds;
const hour = 3_600_000;
const now = 1_800_000_000_000;
let world: RaidWorld;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now });
  container.db = testDatabase();
  container.logger = { warn: vi.fn(), error: vi.fn() } as never;
  Object.assign(container, { client: { user: makeUser(botId, true) } });
  container.antinukeTracker = undefined;
  container.raidRuns = undefined;
  vi.mocked(logMod).mockClear();
  world = makeRaidWorld();
});
afterEach(() => {
  vi.useRealTimers();
  closeDatabase(container.db);
});

const commands = { pause: raidPauseCommand, resume: raidResumeCommand, status: raidStatusCommand };
async function run(sub: keyof typeof commands, options: Record<string, unknown> = {}, at = now) {
  const interaction = { ...raidInput(world, options), createdTimestamp: at };
  await commands[sub](interaction as never, container.db);
  expect(interaction.editReply).toHaveBeenCalledOnce();
  return cardText(interaction.editReply.mock.calls[0]?.[0]);
}
const events = () => vi.mocked(logMod).mock.calls.map(([, event]) => event);
const paused = (invites: number | null, dms: number | null) => {
  world.guild.incidentsData = {
    invitesDisabledUntil: invites === null ? null : new Date(invites),
    dmsDisabledUntil: dms === null ? null : new Date(dms),
  };
};

describe('/raid pause', () => {
  it('pauses both by default, says what that does, and logs who did it', async () => {
    const text = await run('pause', { duration: '2h' });
    const end = now + 2 * hour;
    expect(world.setIncidentActions).toHaveBeenCalledExactlyOnceWith({
      invitesDisabledUntil: end,
      dmsDisabledUntil: end,
    });
    expect(text).toContain(`**Invites:** paused until <t:${end / 1000}:f>`);
    expect(text).toContain(`**DMs between members:** paused until <t:${end / 1000}:f>`);
    expect(text).toContain('Members already here stay');
    expect(events()).toEqual([
      { type: 'raid_pause', actorId, invites: true, dms: true, until: end },
    ]);
    const log = cardText({ components: [modLogCard(events()[0] as never, now)] });
    expect(log).toContain('invites and DMs paused');
    expect(log).toContain(`<@${actorId}>`);
  });

  it('accepts exactly 24 hours, counted from Discord’s clock, and nothing longer', async () => {
    // The host clock runs 5 minutes ahead of Discord's.
    const at = now - 5 * 60_000;
    await run('pause', { duration: '1d', what: 'invites' }, at);
    expect(world.setIncidentActions).toHaveBeenCalledWith({
      invitesDisabledUntil: at + 24 * hour,
      dmsDisabledUntil: null,
    });
    for (const duration of ['25h', '2d', '1441m', '59s', '0m', 'forever', '']) {
      expect(await run('pause', { duration }), duration).toContain('between 1 minute and 24 hours');
    }
    expect(world.setIncidentActions).toHaveBeenCalledOnce();
  });

  it('keeps the other pause as it is, and drops one that is over', async () => {
    paused(now - 1, now + 3 * hour);
    await run('pause', { duration: '1h', what: 'invites' });
    expect(world.setIncidentActions).toHaveBeenLastCalledWith({
      invitesDisabledUntil: now + hour,
      dmsDisabledUntil: now + 3 * hour,
    });
    paused(now - 1, null);
    await run('pause', { duration: '1h', what: 'dms' });
    expect(world.setIncidentActions).toHaveBeenLastCalledWith({
      invitesDisabledUntil: null,
      dmsDisabledUntil: now + hour,
    });
  });

  it('refuses without Manage Server on either side, and a quarantined member', async () => {
    const { ManageGuild } = PermissionFlagsBits;
    world.actor.permissions.remove(ManageGuild);
    expect(await run('pause', { duration: '1h' })).toContain('You need **Manage Server**');
    expect(await run('status')).toContain('You need **Manage Server**');
    world.actor.permissions.add(ManageGuild);
    world.bot.permissions.remove(ManageGuild);
    expect(await run('pause', { duration: '1h' })).toContain('I need **Manage Server**');
    world.bot.permissions.add(ManageGuild);
    beginQuarantine(container.db, { guildId, userId: actorId, roleIds: [], now: 1 });
    expect(await run('pause', { duration: '1h' })).toBe(quarantinedText('?'));
    expect(await run('resume')).toBe(quarantinedText('?'));
    expect(world.setIncidentActions).not.toHaveBeenCalled();
  });

  it('tells a refusal from a lost answer, and logs neither', async () => {
    world.setIncidentActions.mockRejectedValueOnce(
      apiError(RESTJSONErrorCodes.MissingPermissions, 403),
    );
    expect(await run('pause', { duration: '1h' })).toContain('Discord refused');
    world.setIncidentActions.mockRejectedValueOnce(new Error('timeout'));
    expect(await run('pause', { duration: '1h' })).toContain('Check with `/raid status`');
    expect(logMod).not.toHaveBeenCalled();
  });

  it('refuses a second change while one is running, then works again', async () => {
    const entered = signal();
    const release = signal();
    const send = world.setIncidentActions.getMockImplementation();
    world.setIncidentActions.mockImplementationOnce(async (options) => {
      entered.resolve();
      await release.promise;
      return send?.(options) as never;
    });
    const first = run('pause', { duration: '1h' });
    await entered.promise;
    expect(await run('resume')).toContain('Try again in a moment');
    release.resolve();
    await first;
    expect(await run('resume')).toContain('**Invites:** not paused');
  });
});

describe('/raid resume', () => {
  it('ends only what was picked', async () => {
    paused(now + hour, now + 2 * hour);
    const text = await run('resume', { what: 'invites' });
    expect(world.setIncidentActions).toHaveBeenCalledWith({
      invitesDisabledUntil: null,
      dmsDisabledUntil: now + 2 * hour,
    });
    expect(text).toContain('**Invites:** not paused');
    expect(text).toContain('**DMs between members:** paused until');
    expect(events()).toEqual([{ type: 'raid_pause', actorId, invites: true, dms: false }]);
  });

  it('logs only what was really paused, and changes nothing when nothing was', async () => {
    paused(now - 1, now + hour);
    await run('resume');
    expect(events()).toEqual([{ type: 'raid_pause', actorId, invites: false, dms: true }]);
    world.setIncidentActions.mockClear();
    expect(await run('resume')).toContain('nothing to resume');
    expect(world.setIncidentActions).not.toHaveBeenCalled();
  });
});

describe('/raid status', () => {
  it('shows the pauses, a pause set in Server Settings, and the bans left', async () => {
    paused(now + hour, now - 1);
    world.guild.features.push('INVITES_DISABLED');
    setAntinukeSettings(
      container.db,
      guildId,
      { enabled: true, threshold: 5, windowSeconds: 60, mode: 'quarantine' },
      1,
    );
    const text = await run('status');
    expect(text).toContain(`**Invites:** paused until <t:${(now + hour) / 1000}:f>`);
    expect(text).toContain('Server Settings > Invites');
    expect(text).toContain('**DMs between members:** not paused');
    expect(text).toContain('leaves you 4 bans');
    expect(world.setIncidentActions).not.toHaveBeenCalled();
  });

  it('stays open to a quarantined member, and says the rest is refused', async () => {
    paused(now + hour, null);
    beginQuarantine(container.db, { guildId, userId: actorId, roleIds: [], now: 1 });
    const text = await run('status');
    expect(text).toContain(`**Invites:** paused until <t:${(now + hour) / 1000}:f>`);
    expect(text).toContain(`⚠️ ${quarantinedText('?')}`);
  });

  it('still answers when the bot lacks a permission, and says which', async () => {
    world.bot.permissions.remove(PermissionFlagsBits.ManageGuild);
    const text = await run('status');
    expect(text).toContain('**Invites:** not paused');
    expect(text).toContain('⚠️ I need **Manage Server**');
  });
});
