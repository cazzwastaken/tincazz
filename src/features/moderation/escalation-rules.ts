import { and, asc, count, eq } from 'drizzle-orm';
import type { DbOrTx } from '../../db/index.js';
import {
  type EscalationAction,
  escalationActions,
  moderationEscalationRules,
} from '../../db/schema.js';
import {
  durationText,
  moderationDurationHints,
  parseModerationDuration,
} from '../duration/index.js';

export const escalationLimits = {
  /** One warning is already its own step; a rule starts at the second. */
  minWarnings: 2,
  maxWarnings: 20,
  /** Rules per server. */
  maxRules: 10,
} as const;

export interface EscalationRule {
  warnings: number;
  action: EscalationAction;
  /** The timeout length or how long a ban lasts; null for a kick or a permanent ban. */
  durationMs: number | null;
}

/** The raw `/settings escalation add` options. */
export interface EscalationRuleInput {
  warnings: number;
  action: string;
  duration: string | null;
}

export const isEscalationAction = (value: string): value is EscalationAction =>
  (escalationActions as readonly string[]).includes(value);

/** Checks a rule as staff typed it. Returns the reply text for bad input. */
export function parseEscalationRule(input: EscalationRuleInput): EscalationRule | string {
  const { warnings, action, duration } = input;
  const { minWarnings, maxWarnings } = escalationLimits;
  if (!Number.isInteger(warnings) || warnings < minWarnings || warnings > maxWarnings) {
    return `Choose a warning count from ${minWarnings} to ${maxWarnings}.`;
  }
  if (!isEscalationAction(action)) return 'Choose timeout, kick or ban.';
  if (action === 'kick') {
    return duration === null ? { warnings, action, durationMs: null } : 'A kick takes no duration.';
  }
  if (action === 'timeout') {
    if (duration === null) {
      return `A timeout needs a duration. ${moderationDurationHints.timeout}`;
    }
    const ms = parseModerationDuration(duration, 'timeout');
    return ms === null ? moderationDurationHints.timeout : { warnings, action, durationMs: ms };
  }
  if (duration === null) return { warnings, action, durationMs: null };
  const ms = parseModerationDuration(duration, 'ban');
  return ms === null ? moderationDurationHints.ban : { warnings, action, durationMs: ms };
}

/** `timeout for 1 day`, `kick`, `ban for 7 days`, `permanent ban`. */
export function escalationActionText({ action, durationMs }: Omit<EscalationRule, 'warnings'>) {
  if (action === 'kick') return 'kick';
  if (durationMs === null) return 'permanent ban';
  return `${action} for ${durationText(durationMs)}`;
}

/** `3 warnings: timeout for 1 day`. */
export const escalationRuleText = (rule: EscalationRule) =>
  `${rule.warnings} warnings: ${escalationActionText(rule)}`;

export function escalationRules(db: DbOrTx, guildId: string): EscalationRule[] {
  return db
    .select({
      warnings: moderationEscalationRules.warnings,
      action: moderationEscalationRules.action,
      durationMs: moderationEscalationRules.durationMs,
    })
    .from(moderationEscalationRules)
    .where(eq(moderationEscalationRules.guildId, guildId))
    .orderBy(asc(moderationEscalationRules.warnings))
    .all();
}

export function escalationRule(
  db: DbOrTx,
  guildId: string,
  warnings: number,
): EscalationRule | undefined {
  return db
    .select({
      warnings: moderationEscalationRules.warnings,
      action: moderationEscalationRules.action,
      durationMs: moderationEscalationRules.durationMs,
    })
    .from(moderationEscalationRules)
    .where(
      and(
        eq(moderationEscalationRules.guildId, guildId),
        eq(moderationEscalationRules.warnings, warnings),
      ),
    )
    .get();
}

export type SetRuleResult =
  | { kind: 'added' }
  | { kind: 'replaced'; previous: EscalationRule }
  | { kind: 'unchanged' }
  | { kind: 'full' };

const sameRule = (a: EscalationRule, b: EscalationRule) =>
  a.action === b.action && a.durationMs === b.durationMs;

/** Adds the rule for its warning count, or replaces the one there. New counts respect the cap. */
export function setEscalationRule(
  db: DbOrTx,
  guildId: string,
  rule: EscalationRule,
  now: number,
): SetRuleResult {
  return db.transaction((tx) => {
    const previous = escalationRule(tx, guildId, rule.warnings);
    if (previous && sameRule(previous, rule)) return { kind: 'unchanged' };
    if (!previous) {
      const row = tx
        .select({ n: count() })
        .from(moderationEscalationRules)
        .where(eq(moderationEscalationRules.guildId, guildId))
        .get();
      if ((row?.n ?? 0) >= escalationLimits.maxRules) return { kind: 'full' };
    }
    const values = { action: rule.action, durationMs: rule.durationMs, createdAt: now };
    tx.insert(moderationEscalationRules)
      .values({ guildId, warnings: rule.warnings, ...values })
      .onConflictDoUpdate({
        target: [moderationEscalationRules.guildId, moderationEscalationRules.warnings],
        set: values,
      })
      .run();
    return previous ? { kind: 'replaced', previous } : { kind: 'added' };
  });
}

/** Removes the rule for a warning count and returns it, if there was one. */
export function removeEscalationRule(
  db: DbOrTx,
  guildId: string,
  warnings: number,
): EscalationRule | undefined {
  return db
    .delete(moderationEscalationRules)
    .where(
      and(
        eq(moderationEscalationRules.guildId, guildId),
        eq(moderationEscalationRules.warnings, warnings),
      ),
    )
    .returning({
      warnings: moderationEscalationRules.warnings,
      action: moderationEscalationRules.action,
      durationMs: moderationEscalationRules.durationMs,
    })
    .get();
}
