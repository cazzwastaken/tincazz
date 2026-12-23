import { type APIGuildMember, type GuildMember, SnowflakeUtil } from 'discord.js';
import type { giveaways } from '../../db/schema.js';
import { durationText } from '../duration/index.js';
import { giveaway } from './config.js';
import type { GiveawayRoleRules } from './store.js';

/** What the entry rules read from a member. Times are epoch milliseconds. */
export interface EntrantFacts {
  userId: string;
  /** The member's roles, without @everyone. */
  roleIds: readonly string[];
  /** Null when Discord does not say (a member who is not in the server). */
  joinedAt: number | null;
  /** When the member started boosting, or null. */
  premiumSince: number | null;
  /** When the account was created, from its snowflake. */
  createdAt: number;
  isBot: boolean;
}

export type GiveawayRequirementFields = Pick<
  typeof giveaways.$inferSelect,
  'hostId' | 'sponsorId' | 'minAccountAgeMs' | 'minMemberAgeMs' | 'boostersOnly' | 'requireAllRoles'
>;

export interface GiveawayBlocks {
  userIds: ReadonlySet<string>;
  roleIds: ReadonlySet<string>;
}

/** One reason a member cannot enter. Age reasons carry when the member will meet them. */
export type Unmet =
  | { kind: 'host' }
  | { kind: 'sponsor' }
  | { kind: 'bot' }
  | { kind: 'server-blocked' }
  | { kind: 'blocked-role'; roleIds: string[] }
  | { kind: 'missing-role'; all: boolean; roleIds: string[] }
  | { kind: 'account-age'; requiredMs: number; eligibleAt: number }
  | { kind: 'member-age'; requiredMs: number; eligibleAt: number | null }
  | { kind: 'boosters' };

export type EntryVerdict = { ok: true; weight: number } | { ok: false; unmet: Unmet[] };

/**
 * Checks every rule against a member and returns all the ones they miss, so the checklist they
 * see is complete. The host, the sponsor, bots, the server's giveaway blocklist and the
 * giveaway's blocked roles always keep a member out; a bypass role skips only the required roles,
 * the ages and the boosters rule. An entrant's weight is 1 plus the bonus of every bonus role they
 * hold, capped at `giveaway.maxBonusTotal` extra entries.
 */
export function evaluateEntry(
  row: GiveawayRequirementFields,
  rules: GiveawayRoleRules,
  blocks: GiveawayBlocks,
  facts: EntrantFacts,
  now: number,
): EntryVerdict {
  const held = new Set(facts.roleIds);
  const unmet: Unmet[] = [];
  if (facts.userId === row.hostId) unmet.push({ kind: 'host' });
  if (row.sponsorId !== null && facts.userId === row.sponsorId) unmet.push({ kind: 'sponsor' });
  if (facts.isBot) unmet.push({ kind: 'bot' });
  if (blocks.userIds.has(facts.userId) || facts.roleIds.some((id) => blocks.roleIds.has(id))) {
    unmet.push({ kind: 'server-blocked' });
  }
  const blocked = rules.blockedRoleIds.filter((id) => held.has(id));
  if (blocked.length > 0) unmet.push({ kind: 'blocked-role', roleIds: blocked });

  if (bypassRole(rules, held) === undefined)
    unmet.push(...requirementsUnmet(row, rules, held, facts, now));

  if (unmet.length > 0) return { ok: false, unmet };
  return { ok: true, weight: entryWeight(rules, held) };
}

/**
 * The required roles that are gone when that leaves nobody able to meet the rules: one of them with
 * `requireAllRoles`, all of them otherwise, and no bypass role left either. Empty when someone
 * still could.
 */
export function unreachableRequiredRoles(
  row: Pick<GiveawayRequirementFields, 'requireAllRoles'>,
  rules: GiveawayRoleRules,
  roleExists: (roleId: string) => boolean,
): string[] {
  const required = rules.requiredRoleIds;
  const missing = required.filter((id) => !roleExists(id));
  const impossible = row.requireAllRoles
    ? missing.length > 0
    : missing.length > 0 && missing.length === required.length;
  return impossible && !rules.bypassRoleIds.some(roleExists) ? missing : [];
}

function bypassRole(rules: GiveawayRoleRules, held: ReadonlySet<string>): string | undefined {
  return rules.bypassRoleIds.find((id) => held.has(id));
}

function requirementsUnmet(
  row: GiveawayRequirementFields,
  rules: GiveawayRoleRules,
  held: ReadonlySet<string>,
  facts: EntrantFacts,
  now: number,
): Unmet[] {
  const unmet: Unmet[] = [];
  const required = rules.requiredRoleIds;
  if (required.length > 0) {
    const missing = required.filter((id) => !held.has(id));
    const met = row.requireAllRoles ? missing.length === 0 : missing.length < required.length;
    if (!met) {
      unmet.push({
        kind: 'missing-role',
        all: row.requireAllRoles,
        roleIds: row.requireAllRoles ? missing : [...required],
      });
    }
  }
  if (row.minAccountAgeMs !== null && now - facts.createdAt < row.minAccountAgeMs) {
    unmet.push({
      kind: 'account-age',
      requiredMs: row.minAccountAgeMs,
      eligibleAt: facts.createdAt + row.minAccountAgeMs,
    });
  }
  if (
    row.minMemberAgeMs !== null &&
    (facts.joinedAt === null || now - facts.joinedAt < row.minMemberAgeMs)
  ) {
    unmet.push({
      kind: 'member-age',
      requiredMs: row.minMemberAgeMs,
      eligibleAt: facts.joinedAt === null ? null : facts.joinedAt + row.minMemberAgeMs,
    });
  }
  if (row.boostersOnly && facts.premiumSince === null) unmet.push({ kind: 'boosters' });
  return unmet;
}

/** 1 plus the bonus of every bonus role held, capped at `giveaway.maxBonusTotal` extra entries. */
export function entryWeight(rules: GiveawayRoleRules, held: ReadonlySet<string>): number {
  let bonus = 0;
  for (const rule of rules.bonus) if (held.has(rule.roleId)) bonus += rule.bonus;
  return 1 + Math.min(bonus, giveaway.maxBonusTotal);
}

const mentions = (ids: readonly string[]) => ids.map((id) => `<@&${id}>`).join(', ');
const relative = (at: number) => `<t:${Math.ceil(at / 1000)}:R>`;

function requiredRolesLine(row: GiveawayRequirementFields, roleIds: readonly string[]): string {
  if (roleIds.length === 1) return `The ${mentions(roleIds)} role`;
  return row.requireAllRoles
    ? `All of these roles: ${mentions(roleIds)}`
    : `One of these roles: ${mentions(roleIds)}`;
}

const accountAgeLine = (ms: number) => `An account at least ${durationText(ms)} old`;
const memberAgeLine = (ms: number) => `In the server for at least ${durationText(ms)}`;
const boostersLine = 'Server boosters only';

/** Every requirement a member must meet, as checklist labels, in the card's order. */
function requirementLines(row: GiveawayRequirementFields, rules: GiveawayRoleRules): string[] {
  const lines: string[] = [];
  if (rules.requiredRoleIds.length > 0) lines.push(requiredRolesLine(row, rules.requiredRoleIds));
  if (row.minAccountAgeMs !== null) lines.push(accountAgeLine(row.minAccountAgeMs));
  if (row.minMemberAgeMs !== null) lines.push(memberAgeLine(row.minMemberAgeMs));
  if (row.boostersOnly) lines.push(boostersLine);
  return lines;
}

/**
 * The card's lines for a giveaway's rules: requirements, blocked and bypass roles, then bonus
 * entries. Roles are mentions (the card never pings); an empty list means anyone can enter.
 */
export function describeRules(row: GiveawayRequirementFields, rules: GiveawayRoleRules): string[] {
  const lines = requirementLines(row, rules);
  if (rules.blockedRoleIds.length > 0) {
    lines.push(`Not open to ${mentions(rules.blockedRoleIds)}`);
  }
  if (rules.bypassRoleIds.length > 0) {
    lines.push(`${mentions(rules.bypassRoleIds)} skip the requirements`);
  }
  if (rules.bonus.length > 0) {
    const total = rules.bonus.reduce((sum, rule) => sum + rule.bonus, 0);
    const bonuses = rules.bonus.map((rule) => `<@&${rule.roleId}> +${rule.bonus}`).join(', ');
    const cap =
      total > giveaway.maxBonusTotal ? ` (at most +${giveaway.maxBonusTotal} in all)` : '';
    lines.push(`Bonus entries: ${bonuses}${cap}`);
  }
  return lines;
}

/** One ❌ line for each unmet requirement, for the private answer to a refused entry. */
export function describeUnmet(unmet: readonly Unmet[]): string[] {
  return unmet.map((reason) => `❌ ${unmetText(reason)}`);
}

function unmetText(reason: Unmet): string {
  switch (reason.kind) {
    case 'host':
      return "You're hosting this giveaway, so you can't enter it.";
    case 'sponsor':
      return "You're sponsoring this giveaway, so you can't enter it.";
    case 'bot':
      return "Bots can't enter giveaways.";
    case 'server-blocked':
      return "You're on this server's giveaway blocklist.";
    case 'blocked-role':
      return `Members with ${mentions(reason.roleIds)} can't enter this giveaway.`;
    case 'missing-role':
      if (reason.roleIds.length === 1) return `You need the ${mentions(reason.roleIds)} role.`;
      return reason.all
        ? `You still need these roles: ${mentions(reason.roleIds)}.`
        : `You need one of these roles: ${mentions(reason.roleIds)}.`;
    case 'account-age':
      return `Your account must be at least ${durationText(reason.requiredMs)} old: you can enter ${relative(reason.eligibleAt)}.`;
    case 'member-age':
      return reason.eligibleAt === null
        ? `You must have been in the server for at least ${durationText(reason.requiredMs)}.`
        : `You must have been in the server for at least ${durationText(reason.requiredMs)}: you can enter ${relative(reason.eligibleAt)}.`;
    case 'boosters':
      return 'Only server boosters can enter.';
  }
}

/**
 * The full private checklist for a member: ✅ for each requirement they meet (or skip through a
 * bypass role), ❌ with the reason for each they miss, exclusions first. Pairs with
 * `evaluateEntry`, which decides; this only explains.
 */
export function entryChecklist(
  row: GiveawayRequirementFields,
  rules: GiveawayRoleRules,
  blocks: GiveawayBlocks,
  facts: EntrantFacts,
  now: number,
): string[] {
  const verdict = evaluateEntry(row, rules, blocks, facts, now);
  const unmet = verdict.ok ? [] : verdict.unmet;
  const lines = describeUnmet(unmet.filter((reason) => exclusion(reason)));
  const bypass = bypassRole(rules, new Set(facts.roleIds));
  if (bypass !== undefined) {
    if (requirementLines(row, rules).length > 0) {
      lines.push(`✅ <@&${bypass}> skips the other requirements`);
    }
    return lines;
  }
  const missed = new Map(unmet.filter((reason) => !exclusion(reason)).map((u) => [u.kind, u]));
  const check = (kind: Unmet['kind'], label: string) => {
    const reason = missed.get(kind);
    lines.push(reason === undefined ? `✅ ${label}` : `❌ ${unmetText(reason)}`);
  };
  if (rules.requiredRoleIds.length > 0) {
    check('missing-role', requiredRolesLine(row, rules.requiredRoleIds));
  }
  if (row.minAccountAgeMs !== null) check('account-age', accountAgeLine(row.minAccountAgeMs));
  if (row.minMemberAgeMs !== null) check('member-age', memberAgeLine(row.minMemberAgeMs));
  if (row.boostersOnly) check('boosters', boostersLine);
  return lines;
}

function exclusion(reason: Unmet): boolean {
  return (
    reason.kind === 'host' ||
    reason.kind === 'sponsor' ||
    reason.kind === 'bot' ||
    reason.kind === 'server-blocked' ||
    reason.kind === 'blocked-role'
  );
}

/** Join dates closer than this are the same join: ours and Discord's clocks can differ. */
const rejoinToleranceMs = 60_000;

/**
 * Whether a member now in the server since `joinedAt` left it after making `entry`. An entry with no
 * saved join date is judged by when it was made. Once the giveaway has ended, only a return before
 * its end proves they left while it ran.
 */
export function rejoinedSince(
  row: Pick<typeof giveaways.$inferSelect, 'status' | 'endsAt'>,
  entry: { enteredAt: number; joinedAt: number | null },
  joinedAt: number | null,
): boolean {
  if (joinedAt === null || joinedAt <= (entry.joinedAt ?? entry.enteredAt) + rejoinToleranceMs) {
    return false;
  }
  return row.status === 'open' || row.endsAt === null || joinedAt <= row.endsAt;
}

function timestamp(iso: string | null | undefined): number | null {
  if (iso === null || iso === undefined) return null;
  const at = Date.parse(iso);
  return Number.isNaN(at) ? null : at;
}

/** Facts from a member fetched over REST, as the draw re-checks winners. */
export function factsFromApiMember(member: APIGuildMember): EntrantFacts {
  return {
    userId: member.user.id,
    roleIds: member.roles,
    joinedAt: timestamp(member.joined_at),
    premiumSince: timestamp(member.premium_since),
    createdAt: SnowflakeUtil.timestampFrom(member.user.id),
    isBot: member.user.bot === true,
  };
}

/** Facts from an interaction's cached member, as the Enter button checks them. */
export function factsFromGuildMember(member: GuildMember): EntrantFacts {
  return {
    userId: member.id,
    roleIds: member.roles.cache
      .filter((role) => role.id !== member.guild.id)
      .map((role) => role.id),
    joinedAt: member.joinedTimestamp,
    premiumSince: member.premiumSinceTimestamp,
    createdAt: member.user.createdTimestamp,
    isBot: member.user.bot,
  };
}
