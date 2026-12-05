import { container } from '@sapphire/framework';
import type { GuildMember } from 'discord.js';
import { appealsChannelId } from '../appeals/store.js';
import { logMod } from '../logs/index.js';
import { moderationDmDefaults } from '../settings/store.js';
import { countActiveWarnings } from './cases.js';
import {
  activeWarningsText,
  type EscalationRule,
  type EscalationSkip,
  escalationInteractionId,
  escalationRule,
  escalationSkipText,
} from './escalation-rules.js';
import { type Mutation, memberActions } from './member-actions.js';
import { hierarchyProblem, nativeMemberPermissions } from './member-authority.js';
import { noticeMessage } from './member-notify.js';
import {
  banState,
  type WriteContext,
  type WriteResult,
  writeCheckedMember,
} from './member-write.js';

type Recorded = Extract<WriteResult, { kind: 'recorded' }>;

const hierarchySkips = {
  actor: 'moderator-hierarchy',
  bot: 'bot-hierarchy',
  administrator: 'administrator',
} as const;

/**
 * Whether the warning moderator and the bot may both take the rule's action on this user, as
 * `/mod` itself would check it. The bot's state was fetched for the warning, just before.
 */
async function skipReason(
  context: WriteContext,
  rule: EscalationRule,
  targetId: string,
  target: GuildMember | null,
  bot: GuildMember,
): Promise<EscalationSkip | undefined> {
  const { actor, guild } = context;
  const [permission, name] = nativeMemberPermissions[rule.action];
  if (!actor.permissions.has(permission)) return { why: 'moderator-permission', permission: name };
  if (!bot.permissions.has(permission)) return { why: 'bot-permission', permission: name };
  if (target) {
    const problem = hierarchyProblem(actor, bot, target, rule.action, guild.ownerId);
    if (problem) return { why: hierarchySkips[problem] };
    // A rule's timeout must not cut short a longer one staff already gave.
    const until = target.communicationDisabledUntilTimestamp ?? 0;
    if (rule.action === 'timeout' && until > Date.now() + (rule.durationMs ?? 0)) {
      return { why: 'longer-timeout' };
    }
  } else if (rule.action !== 'ban') {
    return { why: 'not-member' };
  }
  if (rule.action === 'ban') {
    // A ban case on a banned user would only change its expiry, which is not what the rule means.
    const state = await banState(guild, targetId);
    if (state === 'unknown') return { why: 'ban-unknown' };
    if (state.banned) return { why: 'already-banned' };
  }
  return undefined;
}

/**
 * The DM choice of an escalated action: the warning's. With appeals on, a ban DMs anyway (it
 * carries the Appeal button) unless staff passed `notify:false` on the warning.
 */
function escalationDm(context: WriteContext, rule: EscalationRule, warnRequest: Mutation) {
  if (warnRequest.dm || rule.action !== 'ban' || warnRequest.notify === false)
    return warnRequest.dm;
  if (!appealsChannelId(context.db, context.guild.id)) return undefined;
  const { includeReason } = moderationDmDefaults(context.db, context.guild.id);
  return { includeReason, explicit: false };
}

/**
 * Applies the server's escalation rule, if a new warning brought the user's active warnings to
 * exactly its count. Run under the same per-user guard as the warning, right after it, so two
 * warnings can never both see the same count. The action goes through the same reserve, write
 * and log path as `/mod`, as a case linked to the warning; its interaction ID stops a second run.
 * Returns the warning's result with the reply and the DM to send adjusted: one DM covers both.
 */
export async function escalateWarning(
  context: WriteContext,
  warnRequest: Mutation,
  warned: Recorded,
): Promise<WriteResult> {
  const { db, guild, actor } = context;
  const { entry: warning, target, bot } = warned;
  if (warning.action !== 'warn' || warning.status !== 'applied') return warned;
  let warnings: number;
  let rule: EscalationRule | undefined;
  try {
    warnings = countActiveWarnings(db, guild.id, warning.targetId);
    rule = escalationRule(db, guild.id, warnings);
  } catch {
    container.logger.error(`Could not read the escalation rules of ${guild.id}`);
    return { ...warned, text: `${warned.text} I couldn't check the escalation rules.` };
  }
  if (!rule) return warned;

  const skip = await skipReason(context, rule, warning.targetId, target, bot);
  if (skip) {
    void logMod(guild.id, {
      type: 'escalation_skipped',
      userId: warning.targetId,
      actorId: actor.id,
      warningCaseId: warning.id,
      warnings,
      rule,
      ...skip,
    });
    return {
      ...warned,
      text: `${warned.text} Escalation skipped at ${activeWarningsText(warnings)}: ${escalationSkipText(skip, 'staff')}. The warning stands.`,
    };
  }

  const reachable = target && !target.user.bot;
  const request: Mutation = {
    action: rule.action,
    targetId: warning.targetId,
    reason: `Automatic: ${activeWarningsText(warnings)}, the last in case #${warning.id}.`,
    // The warning's DM choice, which already follows the staff options and server defaults.
    dm: reachable ? escalationDm(context, rule, warnRequest) : undefined,
    unusedIncludeReason: false,
    durationMs: rule.durationMs ?? 0,
    deleteHours: 0,
  };
  const write = memberActions[rule.action].write(guild, request, target);
  // The checks above leave nothing for the action itself to refuse.
  if (typeof write === 'string' || !write) return warned;
  const result = await writeCheckedMember(
    { ...context, interactionId: escalationInteractionId(context.interactionId) },
    request,
    { bot, target, write },
    {
      relatedCaseId: warning.id,
      automatic: { kind: 'escalation', warnings },
      notice: (saved) =>
        noticeMessage({
          action: 'warn',
          server: guild.name,
          caseId: warning.id,
          reason: warning.reason,
          includeReason: warnRequest.dm?.includeReason ?? false,
          escalation: { action: rule.action, caseId: saved.id, warnings, until: saved.expiresAt },
        }),
    },
  );
  const text = `${warned.text} That makes ${activeWarningsText(warnings)}, so the escalation rule applied: ${result.text}`;
  if (result.kind === 'reply') return { ...warned, text };
  // A kick or ban DM already went out, covering the warning too.
  if (result.notifiedEarly) return { ...warned, text, notice: undefined };
  // Applied: its DM covers the warning. Refused or unconfirmed: the warning's own DM still goes.
  if (result.entry.status === 'applied') return { ...warned, text, notice: result.notice };
  return { ...warned, text };
}
