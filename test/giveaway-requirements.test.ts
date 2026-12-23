import { type APIGuildMember, type GuildMember, SnowflakeUtil } from 'discord.js';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { giveaway } from '../src/features/giveaways/config.js';
import {
  describeRules,
  describeUnmet,
  type EntrantFacts,
  type EntryVerdict,
  entryChecklist,
  evaluateEntry,
  factsFromApiMember,
  factsFromGuildMember,
  type GiveawayRequirementFields,
  type Unmet,
  unreachableRequiredRoles,
} from '../src/features/giveaways/requirements.js';
import type { GiveawayRoleRules } from '../src/features/giveaways/store.js';

const hour = 3_600_000;
const day = 24 * hour;
const now = Date.UTC(2026, 11, 21);

const host = '100000000000000001';
const sponsor = '100000000000000002';
const member = '100000000000000003';
const [vip, patron, muted, bypass, booster, banned] = [
  '200000000000000001',
  '200000000000000002',
  '200000000000000003',
  '200000000000000004',
  '200000000000000005',
  '200000000000000006',
];

const open: GiveawayRequirementFields = {
  hostId: host,
  sponsorId: null,
  minAccountAgeMs: null,
  minMemberAgeMs: null,
  boostersOnly: false,
  requireAllRoles: false,
};
const noRules: GiveawayRoleRules = {
  requiredRoleIds: [],
  blockedRoleIds: [],
  bypassRoleIds: [],
  bonus: [],
};
const noBlocks = { userIds: new Set<string>(), roleIds: new Set<string>() };

function facts(changes: Partial<EntrantFacts> = {}): EntrantFacts {
  return {
    userId: member,
    roleIds: [],
    joinedAt: now - 30 * day,
    premiumSince: null,
    createdAt: now - 365 * day,
    isBot: false,
    ...changes,
  };
}

const strict: GiveawayRequirementFields = {
  ...open,
  sponsorId: sponsor,
  minAccountAgeMs: 30 * day,
  minMemberAgeMs: 7 * day,
  boostersOnly: true,
  requireAllRoles: true,
};
const strictRules: GiveawayRoleRules = {
  requiredRoleIds: [vip, patron],
  blockedRoleIds: [muted],
  bypassRoleIds: [bypass],
  bonus: [{ roleId: booster, bonus: 3 }],
};

const kinds = (verdict: EntryVerdict) =>
  verdict.ok ? [] : verdict.unmet.map((reason) => reason.kind);

describe('unreachableRequiredRoles', () => {
  const roleId = fc.constantFrom<string>('1', '2', '3', '4', '5', '6');

  it('reports missing roles exactly when nobody holding existing roles could qualify', async () => {
    await fc.assert(
      fc.property(
        fc.uniqueArray(roleId),
        fc.uniqueArray(roleId),
        fc.uniqueArray(roleId),
        fc.boolean(),
        (required, bypassing, existing, requireAllRoles) => {
          const row = { ...open, requireAllRoles };
          const rules = { ...noRules, requiredRoleIds: required, bypassRoleIds: bypassing };
          const gone = unreachableRequiredRoles(row, rules, (id) => existing.includes(id));
          // The best-placed member holds every role there is.
          const best = evaluateEntry(row, rules, noBlocks, facts({ roleIds: existing }), now);
          expect(gone.length === 0).toBe(best.ok);
          expect(gone.every((id) => required.includes(id) && !existing.includes(id))).toBe(true);
        },
      ),
    );
  });
});

describe('evaluateEntry', () => {
  it('lets anyone into a giveaway without rules, with one entry', () => {
    expect(evaluateEntry(open, noRules, noBlocks, facts(), now)).toEqual({ ok: true, weight: 1 });
  });

  it('keeps out the host, the sponsor, bots and the blocklist', () => {
    const row = { ...open, sponsorId: sponsor };
    expect(kinds(evaluateEntry(row, noRules, noBlocks, facts({ userId: host }), now))).toEqual([
      'host',
    ]);
    expect(kinds(evaluateEntry(row, noRules, noBlocks, facts({ userId: sponsor }), now))).toEqual([
      'sponsor',
    ]);
    expect(kinds(evaluateEntry(row, noRules, noBlocks, facts({ isBot: true }), now))).toEqual([
      'bot',
    ]);
    const blocks = { userIds: new Set([member]), roleIds: new Set([banned]) };
    expect(kinds(evaluateEntry(row, noRules, blocks, facts(), now))).toEqual(['server-blocked']);
    expect(
      kinds(
        evaluateEntry(
          row,
          noRules,
          { ...noBlocks, roleIds: blocks.roleIds },
          facts({ roleIds: [banned] }),
          now,
        ),
      ),
    ).toEqual(['server-blocked']);
  });

  it('reports every unmet requirement at once', () => {
    const newcomer = facts({
      userId: host,
      isBot: true,
      roleIds: [vip, muted],
      joinedAt: now - hour,
      createdAt: now - 2 * day,
    });
    const verdict = evaluateEntry(strict, strictRules, noBlocks, newcomer, now);
    expect(verdict).toEqual({
      ok: false,
      unmet: [
        { kind: 'host' },
        { kind: 'bot' },
        { kind: 'blocked-role', roleIds: [muted] },
        { kind: 'missing-role', all: true, roleIds: [patron] },
        { kind: 'account-age', requiredMs: 30 * day, eligibleAt: now - 2 * day + 30 * day },
        { kind: 'member-age', requiredMs: 7 * day, eligibleAt: now - hour + 7 * day },
        { kind: 'boosters' },
      ],
    });
  });

  it('needs any one required role unless all are required', () => {
    const any = { ...open, requireAllRoles: false };
    const rules = { ...noRules, requiredRoleIds: [vip, patron] };
    expect(evaluateEntry(any, rules, noBlocks, facts({ roleIds: [patron] }), now).ok).toBe(true);
    expect(kinds(evaluateEntry(any, rules, noBlocks, facts(), now))).toEqual(['missing-role']);
    const all = { ...open, requireAllRoles: true };
    expect(evaluateEntry(all, rules, noBlocks, facts({ roleIds: [patron] }), now)).toEqual({
      ok: false,
      unmet: [{ kind: 'missing-role', all: true, roleIds: [vip] }],
    });
    expect(evaluateEntry(all, rules, noBlocks, facts({ roleIds: [vip, patron] }), now).ok).toBe(
      true,
    );
  });

  it('counts a member whose join time is unknown as too new', () => {
    const row = { ...open, minMemberAgeMs: day };
    expect(evaluateEntry(row, noRules, noBlocks, facts({ joinedAt: null }), now)).toEqual({
      ok: false,
      unmet: [{ kind: 'member-age', requiredMs: day, eligibleAt: null }],
    });
    expect(evaluateEntry(row, noRules, noBlocks, facts({ joinedAt: now - day }), now).ok).toBe(
      true,
    );
  });

  it('lets a bypass role skip requirements but never the blocks', () => {
    const fresh = { roleIds: [bypass], joinedAt: now, createdAt: now };
    expect(evaluateEntry(strict, strictRules, noBlocks, facts(fresh), now)).toEqual({
      ok: true,
      weight: 1,
    });
    const blocked = facts({ ...fresh, roleIds: [bypass, muted] });
    expect(evaluateEntry(strict, strictRules, noBlocks, blocked, now)).toEqual({
      ok: false,
      unmet: [{ kind: 'blocked-role', roleIds: [muted] }],
    });
    const listed = { userIds: new Set([member]), roleIds: new Set<string>() };
    expect(kinds(evaluateEntry(strict, strictRules, listed, facts(fresh), now))).toEqual([
      'server-blocked',
    ]);
    expect(
      kinds(
        evaluateEntry(strict, strictRules, noBlocks, facts({ ...fresh, userId: sponsor }), now),
      ),
    ).toEqual(['sponsor']);
  });

  it('adds bonus entries for held bonus roles, capped', () => {
    const rules: GiveawayRoleRules = {
      ...noRules,
      bonus: [
        { roleId: vip, bonus: 10 },
        { roleId: patron, bonus: 10 },
        { roleId: booster, bonus: 3 },
        { roleId: bypass, bonus: 10 },
      ],
    };
    const weight = (roleIds: string[]) =>
      evaluateEntry(open, rules, noBlocks, facts({ roleIds }), now);
    expect(weight([])).toEqual({ ok: true, weight: 1 });
    expect(weight([booster])).toEqual({ ok: true, weight: 4 });
    expect(weight([vip, booster])).toEqual({ ok: true, weight: 14 });
    expect(weight([vip, patron, booster, bypass])).toEqual({
      ok: true,
      weight: 1 + giveaway.maxBonusTotal,
    });
  });

  const roleArb = fc.constantFrom(vip, patron, muted, bypass, booster, banned);
  const rulesArb = fc.record({
    requiredRoleIds: fc.uniqueArray(roleArb, { maxLength: 3 }),
    blockedRoleIds: fc.uniqueArray(roleArb, { maxLength: 2 }),
    bypassRoleIds: fc.uniqueArray(roleArb, { maxLength: 2 }),
    bonus: fc.uniqueArray(fc.record({ roleId: roleArb, bonus: fc.integer({ min: 1, max: 10 }) }), {
      selector: (rule) => rule.roleId,
      maxLength: 5,
    }),
  });
  const rowArb = fc.record({
    hostId: fc.constantFrom(host, member),
    sponsorId: fc.constantFrom(null, sponsor, member),
    minAccountAgeMs: fc.option(fc.integer({ min: hour, max: 365 * day }), { nil: null }),
    minMemberAgeMs: fc.option(fc.integer({ min: hour, max: 365 * day }), { nil: null }),
    boostersOnly: fc.boolean(),
    requireAllRoles: fc.boolean(),
  });
  const factsArb = fc.record({
    userId: fc.constantFrom(member, host, sponsor),
    roleIds: fc.uniqueArray(roleArb, { maxLength: 6 }),
    joinedAt: fc.option(fc.integer({ min: now - 400 * day, max: now }), { nil: null }),
    premiumSince: fc.option(fc.integer({ min: now - 400 * day, max: now }), { nil: null }),
    createdAt: fc.integer({ min: now - 400 * day, max: now }),
    isBot: fc.boolean(),
  });
  const blocksArb = fc.record({
    userIds: fc
      .uniqueArray(fc.constantFrom(member, host), { maxLength: 2 })
      .map((ids) => new Set<string>(ids)),
    roleIds: fc.uniqueArray(roleArb, { maxLength: 2 }).map((ids) => new Set<string>(ids)),
  });

  it('decides, weighs and reports consistently for any member', async () => {
    await fc.assert(
      fc.property(rowArb, rulesArb, blocksArb, factsArb, (row, rules, blocks, member) => {
        const verdict = evaluateEntry(row, rules, blocks, member, now);
        const held = new Set(member.roleIds);
        const excluded =
          member.userId === row.hostId ||
          member.userId === row.sponsorId ||
          member.isBot ||
          blocks.userIds.has(member.userId) ||
          member.roleIds.some((id) => blocks.roleIds.has(id)) ||
          rules.blockedRoleIds.some((id) => held.has(id));
        const bypassed = rules.bypassRoleIds.some((id) => held.has(id));
        if (excluded) expect(verdict.ok).toBe(false);
        if (verdict.ok) {
          expect(verdict.weight).toBeGreaterThanOrEqual(1);
          expect(verdict.weight).toBeLessThanOrEqual(1 + giveaway.maxBonusTotal);
        } else {
          expect(verdict.unmet.length).toBeGreaterThan(0);
          expect(new Set(verdict.unmet.map((reason) => reason.kind)).size).toBe(
            verdict.unmet.length,
          );
          expect(describeUnmet(verdict.unmet)).toHaveLength(verdict.unmet.length);
        }
        // A bypass role leaves only the exclusions.
        const plain = { ...row, minAccountAgeMs: null, minMemberAgeMs: null, boostersOnly: false };
        const withoutRequirements = evaluateEntry(
          plain,
          { ...rules, requiredRoleIds: [] },
          blocks,
          member,
          now,
        );
        if (bypassed) expect(verdict).toEqual(withoutRequirements);
        // Exclusions never depend on the requirements.
        expect(withoutRequirements.ok).toBe(!excluded);
        // The checklist marks a miss exactly when the entry is refused.
        const checklist = entryChecklist(row, rules, blocks, member, now);
        expect(checklist.some((line) => line.startsWith('❌'))).toBe(!verdict.ok);
      }),
    );
  });
});

describe('rule and reason text', () => {
  it('describes a giveaway rules for its card', () => {
    expect(describeRules(open, noRules)).toEqual([]);
    expect(
      describeRules(strict, {
        ...strictRules,
        bonus: [
          { roleId: booster, bonus: 10 },
          { roleId: vip, bonus: 10 },
          { roleId: patron, bonus: 10 },
        ],
      }),
    ).toEqual([
      `All of these roles: <@&${vip}>, <@&${patron}>`,
      'An account at least 30 days old',
      'In the server for at least 1 week',
      'Server boosters only',
      `Not open to <@&${muted}>`,
      `<@&${bypass}> skip the requirements`,
      `Bonus entries: <@&${booster}> +10, <@&${vip}> +10, <@&${patron}> +10 (at most +25 in all)`,
    ]);
    expect(describeRules(open, { ...noRules, requiredRoleIds: [vip, patron] })).toEqual([
      `One of these roles: <@&${vip}>, <@&${patron}>`,
    ]);
  });

  it('explains each unmet requirement', () => {
    const unmet: Unmet[] = [
      { kind: 'missing-role', all: false, roleIds: [vip, patron] },
      { kind: 'missing-role', all: true, roleIds: [vip] },
      { kind: 'account-age', requiredMs: 7 * day, eligibleAt: 1_700_000_000_500 },
      { kind: 'member-age', requiredMs: day, eligibleAt: null },
    ];
    expect(describeUnmet(unmet)).toEqual([
      `❌ You need one of these roles: <@&${vip}>, <@&${patron}>.`,
      `❌ You need the <@&${vip}> role.`,
      '❌ Your account must be at least 1 week old: you can enter <t:1700000001:R>.',
      '❌ You must have been in the server for at least 1 day.',
    ]);
  });

  it('lists met and unmet requirements in the checklist', () => {
    const almost = facts({ roleIds: [vip, patron], joinedAt: now - hour });
    expect(entryChecklist(strict, strictRules, noBlocks, almost, now)).toEqual([
      `✅ All of these roles: <@&${vip}>, <@&${patron}>`,
      '✅ An account at least 30 days old',
      `❌ You must have been in the server for at least 1 week: you can enter <t:${(now - hour + 7 * day) / 1000}:R>.`,
      '❌ Only server boosters can enter.',
    ]);
    expect(
      entryChecklist(strict, strictRules, noBlocks, facts({ roleIds: [bypass, muted] }), now),
    ).toEqual([
      `❌ Members with <@&${muted}> can't enter this giveaway.`,
      `✅ <@&${bypass}> skips the other requirements`,
    ]);
    expect(entryChecklist(open, noRules, noBlocks, facts(), now)).toEqual([]);
  });
});

describe('member facts', () => {
  const userId = SnowflakeUtil.generate({ timestamp: now - 100 * day }).toString();

  it('reads a REST member', () => {
    const api = {
      user: {
        id: userId,
        username: 'x',
        discriminator: '0',
        global_name: null,
        avatar: null,
        bot: true,
      },
      roles: [vip],
      joined_at: new Date(now - day).toISOString(),
      premium_since: null,
      deaf: false,
      mute: false,
      flags: 0,
    } as APIGuildMember;
    expect(factsFromApiMember(api)).toEqual({
      userId,
      roleIds: [vip],
      joinedAt: now - day,
      premiumSince: null,
      createdAt: now - 100 * day,
      isBot: true,
    });
    expect(
      factsFromApiMember({ ...api, joined_at: null, premium_since: new Date(now).toISOString() }),
    ).toMatchObject({
      joinedAt: null,
      premiumSince: now,
    });
  });

  it('reads a cached member without @everyone', () => {
    const guildId = '300000000000000001';
    const roles = new Map([guildId, vip].map((id) => [id, { id }]));
    const cache = {
      filter: (keep: (role: { id: string }) => boolean) => {
        const kept = [...roles.values()].filter(keep);
        return { map: <T>(fn: (role: { id: string }) => T) => kept.map(fn) };
      },
    };
    const guildMember = {
      id: userId,
      guild: { id: guildId },
      roles: { cache },
      joinedTimestamp: now - day,
      premiumSinceTimestamp: now - hour,
      user: { createdTimestamp: now - 100 * day, bot: false },
    } as unknown as GuildMember;
    expect(factsFromGuildMember(guildMember)).toEqual({
      userId,
      roleIds: [vip],
      joinedAt: now - day,
      premiumSince: now - hour,
      createdAt: now - 100 * day,
      isBot: false,
    });
  });
});
