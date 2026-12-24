import type { ChatInputCommandInteraction } from 'discord.js';
import { logConfig } from '../logs/index.js';
import type { SettingsDeps } from '../settings/deps.js';
import { accents, card, cardReply, errorReply } from '../ui/index.js';
import {
  activeWarningsText,
  escalationActionText,
  escalationLimits,
  escalationRuleText,
  parseEscalationRule,
  removeEscalationRule,
  setEscalationRule,
} from './escalation-rules.js';

const done = (text: string) => cardReply(card(accents.brand, text), { ephemeral: true });

/** `/settings escalation add`: what a new warning at a given active count does. */
export async function escalationAddCommand(
  interaction: ChatInputCommandInteraction,
  { db }: SettingsDeps,
) {
  const guildId = interaction.guildId as string;
  const { options } = interaction;
  const rule = parseEscalationRule({
    warnings: options.getInteger('warnings', true),
    action: options.getString('action', true),
    duration: options.getString('duration'),
  });
  if (typeof rule === 'string') return interaction.reply(errorReply(rule));
  const now = Date.now();
  const result = setEscalationRule(db, guildId, rule, now);
  const what = escalationActionText(rule);
  if (result.kind === 'unchanged') {
    return interaction.reply(
      errorReply(`At ${activeWarningsText(rule.warnings)} the rule is already **${what}**.`),
    );
  }
  if (result.kind === 'full') {
    return interaction.reply(
      errorReply(
        `A server can have up to ${escalationLimits.maxRules} rules. Remove one with \`/settings escalation remove\` first.`,
      ),
    );
  }
  const previous = result.kind === 'replaced' ? result.previous : undefined;
  void logConfig(
    guildId,
    { type: 'escalation_rule_set', actorId: interaction.user.id, rule, previous },
    now,
  );
  const instead = previous ? ` instead of **${escalationActionText(previous)}**` : '';
  return interaction.reply(
    done(
      `At **${activeWarningsText(rule.warnings)}**, a new warning now means **${what}**${instead}. It applies only when the moderator who warns and I both have the permission and role position for it; otherwise the warning stands and the reply says why.`,
    ),
  );
}

/** `/settings escalation remove`. */
export async function escalationRemoveCommand(
  interaction: ChatInputCommandInteraction,
  { db }: SettingsDeps,
) {
  const guildId = interaction.guildId as string;
  const warnings = interaction.options.getInteger('warnings', true);
  const removed = removeEscalationRule(db, guildId, warnings);
  if (!removed) {
    return interaction.reply(
      errorReply(`There is no rule at ${warnings} warning${warnings === 1 ? '' : 's'}.`),
    );
  }
  const now = Date.now();
  void logConfig(
    guildId,
    { type: 'escalation_rule_removed', actorId: interaction.user.id, rule: removed },
    now,
  );
  return interaction.reply(done(`Removed the rule for **${escalationRuleText(removed)}**.`));
}
