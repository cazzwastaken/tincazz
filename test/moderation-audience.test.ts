import { container } from '@sapphire/framework';
import {
  ChannelFlagsBitField,
  ChannelType,
  type ClientUser,
  Collection,
  type Guild,
  type GuildChannel,
  OverwriteType,
  PermissionFlagsBits,
} from 'discord.js';
import * as fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { closeDatabase } from '../src/db/index.js';
import {
  canLogChannelSignal,
  messageLogCoverage,
} from '../src/features/moderation/message-audience.js';
import { setLogChannel } from '../src/features/settings/store.js';
import { testDatabase } from './support/db.js';
import {
  botId,
  guildId,
  hasIn,
  type OverwriteSpec,
  type RoleSpec,
  realChannel,
  realGuild,
} from './support/hall-permissions.js';

const V = PermissionFlagsBits.ViewChannel;
const H = PermissionFlagsBits.ReadMessageHistory;
const sourceId = '20';
const logId = '30';

beforeEach(() => {
  container.db = testDatabase();
  setLogChannel(container.db, guildId, 'mod', logId, 1);
  container.client = { user: { id: botId } as ClientUser } as never;
});
afterEach(() => closeDatabase(container.db));

/** A guild and two text channels on discord.js' own permission math, as the bot would see them. */
function world(roles: Record<string, RoleSpec>, source: OverwriteSpec[], log: OverwriteSpec[]) {
  const setup = realGuild(roles);
  const channels = new Collection<string, GuildChannel>();
  const guild = Object.assign(setup.guild, { available: true, channels: { cache: channels } });
  const add = (id: string, overwrites: OverwriteSpec[]) => {
    const channel = Object.assign(realChannel(setup, id, overwrites), {
      type: ChannelType.GuildText,
      flags: new ChannelFlagsBitField(0),
    });
    channels.set(id, channel);
    return channel;
  };
  return {
    setup,
    add,
    source: add(sourceId, source),
    log: add(logId, log),
    logs: () => canLogChannelSignal(container.db, guild as unknown as Guild, sourceId),
    coverage: () => messageLogCoverage(container.db, guild as unknown as Guild),
  };
}

const role = (id: string, allow = 0n, deny = 0n): OverwriteSpec => ({
  id,
  type: OverwriteType.Role,
  allow,
  deny,
});
const person = (id: string, allow = 0n, deny = 0n): OverwriteSpec => ({
  id,
  type: OverwriteType.Member,
  allow,
  deny,
});

describe('message log audience with discord.js permission math', () => {
  it('logs a public source into a staff-only log channel', () => {
    const w = world(
      { [guildId]: { view: true, history: true }, staff: { view: true, history: true } },
      [],
      [role(guildId, 0n, V), role('staff', V)],
    );
    expect(w.logs()).toBe(true);
  });

  it('logs on a gated server when the staff role can read the source on its own', () => {
    // @everyone sees nothing; Member and Staff each grant View and history at server level.
    const roles = {
      [guildId]: { view: false },
      member: { view: true, history: true },
      staff: { view: true, history: true },
    };
    const w = world(roles, [], [role('member', 0n, V)]);
    expect(hasIn(w.setup, w.log, '5', ['staff'], V)).toBe(true);
    expect(hasIn(w.setup, w.log, '5', ['member'], V)).toBe(false);
    expect(w.logs()).toBe(true);
  });

  it('refuses a gated server whose staff role relies on Member to read the source', () => {
    // Staff has no View of its own: it sees the log channel by overwrite but the source only
    // through Member. The guard can't know every staff member also holds Member, so it refuses.
    const roles = {
      [guildId]: { view: false },
      member: { view: true, history: true },
      staff: { view: false, history: true },
    };
    const w = world(roles, [], [role('member', 0n, V), role('staff', V)]);
    expect(hasIn(w.setup, w.log, '5', ['staff'], V)).toBe(true);
    expect(hasIn(w.setup, w.source, '5', ['staff'], V)).toBe(false);
    expect(w.logs()).toBe(false);
    // Letting Staff into the source too closes the gap.
    expect(world(roles, [role('staff', V)], [role('member', 0n, V), role('staff', V)]).logs()).toBe(
      true,
    );
  });

  it('needs a staff allow on a source that hides itself from @everyone by overwrite', () => {
    // The source is gated by an @everyone View deny and lets Member back in by overwrite. Staff
    // has View and history at server level, but the @everyone deny removes it in that channel.
    const roles = {
      [guildId]: { view: true, history: true },
      member: { view: false },
      staff: { view: true, history: true },
    };
    const gated = [role(guildId, 0n, V), role('member', V | H)];
    const staffOnly = [role(guildId, 0n, V), role('staff', V)];
    const w = world(roles, gated, staffOnly);
    expect(hasIn(w.setup, w.source, '5', ['staff'], V)).toBe(false);
    expect(w.logs()).toBe(false);
    // An allow overwrite for Staff on the source closes the gap.
    const opened = world(roles, [...gated, role('staff', V | H)], staffOnly);
    expect(hasIn(opened.setup, opened.source, '5', ['staff'], V | H)).toBe(true);
    expect(opened.logs()).toBe(true);
  });

  it('refuses a source a role can see but not read the history of, unless the log denies it too', () => {
    const roles = { [guildId]: { view: true, history: true }, muted: { view: false } };
    const hideHistory = [role('muted', 0n, H)];
    const w = world(roles, hideHistory, []);
    expect(hasIn(w.setup, w.source, '5', ['muted'], V)).toBe(true);
    expect(hasIn(w.setup, w.source, '5', ['muted'], H)).toBe(false);
    expect(hasIn(w.setup, w.log, '5', ['muted'], V)).toBe(true);
    expect(w.logs()).toBe(false);
    // A Read Message History deny on the log channel would not hide new cards: it must deny View.
    expect(world(roles, hideHistory, [role('muted', 0n, H)]).logs()).toBe(false);
    expect(world(roles, hideHistory, [role('muted', 0n, V)]).logs()).toBe(true);
  });

  it('refuses a member denied on the source who can read the log channel', () => {
    const roles = { [guildId]: { view: true, history: true } };
    expect(world(roles, [person('5', 0n, V)], []).logs()).toBe(false);
    expect(world(roles, [person('5', 0n, H)], []).logs()).toBe(false);
    expect(world(roles, [person('5', 0n, H)], [person('5', 0n, V)]).logs()).toBe(true);
  });

  it('refuses when roles cannot be resolved', () => {
    const w = world({ [guildId]: { view: true, history: true } }, [], []);
    (w.setup.guild as { roles: { cache: Collection<string, unknown> } }).roles.cache.clear();
    expect(w.logs()).toBe(false);
  });

  it('never posts where someone can read who could not read the source (random overwrites)', async () => {
    const ids = ['member', 'restricted', 'staff'] as const;
    const bits = fc.constantFrom(
      [0n, 0n],
      [V, 0n],
      [0n, V],
      [H, 0n],
      [0n, H],
      [V | H, 0n],
      [0n, V | H],
      [V, H],
      [H, V],
    );
    const overwriteSet = fc.record({
      [guildId]: bits,
      member: bits,
      restricted: bits,
      staff: bits,
      '5': bits,
    });
    const base = fc.record({ view: fc.boolean(), history: fc.boolean() });
    const bases = fc.record({ [guildId]: base, member: base, restricted: base, staff: base });
    const toSpecs = (set: Record<string, readonly bigint[]>): OverwriteSpec[] =>
      Object.entries(set).flatMap(([id, [allow = 0n, deny = 0n]]) =>
        allow === 0n && deny === 0n
          ? []
          : [id === '5' ? person(id, allow, deny) : role(id, allow, deny)],
      );
    const subsets = Array.from({ length: 8 }, (_, mask) =>
      ids.filter((_id, index) => (mask >> index) & 1),
    );
    let logged = 0;
    await fc.assert(
      fc.property(bases, overwriteSet, overwriteSet, (roles, src, dst) => {
        const w = world(roles, toSpecs(src), toSpecs(dst));
        if (!w.logs()) return;
        logged++;
        for (const held of subsets) {
          for (const id of ['5', '6']) {
            if (hasIn(w.setup, w.log, id, [...held], V)) {
              expect(hasIn(w.setup, w.source, id, [...held], V | H)).toBe(true);
            }
          }
        }
      }),
      { numRuns: 2000 },
    );
    // The property must not hold only because nothing is ever logged.
    expect(logged).toBeGreaterThan(0);
  });
});

describe('message log coverage for /settings', () => {
  it('counts the text channels that pass, leaving the log channels out', () => {
    const w = world(
      { [guildId]: { view: true, history: true }, staff: { view: true, history: true } },
      [],
      [role(guildId, 0n, V), role('staff', V)],
    );
    w.add('21', [role(guildId, 0n, V)]);
    expect(w.coverage()).toEqual({ checked: 2, passing: 1 });
  });

  it('explains why none pass, naming a role and a channel', () => {
    const w = world(
      { [guildId]: { view: true, history: true }, staff: { view: true, history: true } },
      [role(guildId, 0n, V)],
      [role(guildId, 0n, V), role('staff', V)],
    );
    const coverage = w.coverage();
    expect(coverage).toMatchObject({ checked: 1, passing: 0 });
    expect(coverage.whyNone).toContain('<@&staff> can see the mod log channel');
    expect(coverage.whyNone).toContain(`<#${sourceId}>`);
    expect(coverage.whyNone).toContain('allow overwrite');
  });

  it('says when no mod log is set', () => {
    const w = world({ [guildId]: { view: true, history: true } }, [], []);
    setLogChannel(container.db, guildId, 'mod', null, 2);
    expect(w.coverage().whyNone).toContain('No mod log is set');
  });
});
