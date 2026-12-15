import {
  ActionRowBuilder,
  type APIContainerComponent,
  ButtonBuilder,
  ButtonStyle,
  ComponentType,
  ContainerBuilder,
  LabelBuilder,
  type MessageCreateOptions,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
} from 'discord.js';
import type { ModerationCase } from '../moderation/cases.js';
import { staffText } from '../moderation/staff-text.js';
import { accents, card, cardReply, serverName } from '../ui/index.js';
import { appealLimits } from './config.js';
import { type AppealBanId, appealTextInputId, encodeAppealId } from './custom-ids.js';
import type { Appeal } from './store.js';

const at = (ms: number) => `<t:${Math.floor(ms / 1000)}:f>`;

/** Discord's limit for the text of one message, across every text block of a card. */
const cardTextMax = 4000;
/** The most an escaped reason (the ban's or a denial's) takes on the card. */
const reasonMax = 1100;

/** Cuts text to `max` UTF-16 units with an ellipsis, never inside a surrogate pair. */
function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  let end = max - 1;
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end--;

  // Keep escaped backslashes in pairs so the ellipsis never follows a dangling escape.
  let start = end;
  while (text[start - 1] === '\\') start--;
  return `${text.slice(0, end - ((end - start) % 2))}…`;
}

/** The Appeal button under a ban DM. */
function appealButtonRow(ban: AppealBanId) {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(encodeAppealId({ ...ban, kind: 'open' }))
      .setLabel('Appeal')
      .setStyle(ButtonStyle.Secondary),
  );
}

/**
 * A ban DM with the Appeal button for its case under it. A DM that already carries a card keeps
 * it: the button joins the card's own rows, so the notice text stays.
 */
export function withAppealButton(
  message: MessageCreateOptions,
  ban: AppealBanId,
): MessageCreateOptions {
  const row = appealButtonRow(ban);
  const components = message.components ?? [];
  let found = false;
  const next = components.map((component) => {
    const container = containerBuilder(component);
    if (!container) return component;
    found = true;
    container.addActionRowComponents(row);
    return container;
  });
  return { ...message, components: found ? next : [row] };
}

type MessageComponent = NonNullable<MessageCreateOptions['components']>[number];

/** The card of a message component, whether it is a builder or already-built data. */
function containerBuilder(component: MessageComponent): ContainerBuilder | undefined {
  if (component instanceof ContainerBuilder) return component;
  const data = 'toJSON' in component ? component.toJSON() : component;
  if (!isApiContainer(data)) return undefined;
  return new ContainerBuilder(data);
}

/** Whether already-built component data is a card. */
function isApiContainer(data: unknown): data is APIContainerComponent {
  if (typeof data !== 'object' || data === null || !('type' in data)) return false;
  return data.type === ComponentType.Container;
}

/** The form the Appeal button opens. */
export function appealModal(ban: AppealBanId): ModalBuilder {
  return new ModalBuilder()
    .setCustomId(encodeAppealId({ ...ban, kind: 'form' }))
    .setTitle('Appeal your ban')
    .addLabelComponents(
      new LabelBuilder()
        .setLabel('Why should the ban be lifted?')
        .setDescription(
          "Staff read and decide. If you submitted before, I'll check your original appeal.",
        )
        .setTextInputComponent(
          new TextInputBuilder()
            .setCustomId(appealTextInputId)
            .setStyle(TextInputStyle.Paragraph)
            .setMinLength(appealLimits.textMin)
            .setMaxLength(appealLimits.textMax)
            .setRequired(true),
        ),
    );
}

/** The optional reason form Deny opens. */
export function denyModal(guildId: string, caseId: number): ModalBuilder {
  return new ModalBuilder()
    .setCustomId(encodeAppealId({ kind: 'deny-form', guildId, caseId }))
    .setTitle(`Deny the appeal of case #${caseId}`)
    .addLabelComponents(
      new LabelBuilder()
        .setLabel('Reason (optional)')
        .setDescription('Sent to the banned user with the decision.')
        .setTextInputComponent(
          new TextInputBuilder()
            .setCustomId(appealTextInputId)
            .setStyle(TextInputStyle.Paragraph)
            .setMaxLength(appealLimits.denyReasonMax)
            .setRequired(false),
        ),
    );
}

const unbanText: Record<ModerationCase['status'], (id: number) => string> = {
  applied: (id) => `Unbanned in case #${id}.`,
  failed: (id) =>
    `⚠️ Discord refused the unban (case #${id}). Check my permissions, then lift it with \`/unban\` if the ban should end.`,
  unknown: (id) =>
    `⚠️ Discord didn't confirm the unban (case #${id}), and it won't be retried. Check Discord's ban list and audit log.`,
  pending: (id) =>
    `⚠️ No result is recorded for the unban (case #${id}). Check Discord's audit log before trying again.`,
};

/** The stored unban result, shared by the card and a reply to a stale button. */
export function appealUnbanText(appeal: Appeal, unban: ModerationCase | undefined) {
  if (appeal.status !== 'accepted') return undefined;
  if (unban) return unbanText[unban.status](unban.id);
  return appeal.unbanCaseId === null
    ? 'The ban was already lifted, so nothing was undone.'
    : `The result of unban case #${appeal.unbanCaseId} is unavailable. Check Discord's audit log.`;
}

function decisionLines(appeal: Appeal, unban: ModerationCase | undefined): string[] {
  if (appeal.status === 'open' || !appeal.decidedBy || appeal.decidedAt === null) return [];
  const by = `<@${appeal.decidedBy}> (${appeal.decidedBy}) ${at(appeal.decidedAt)}`;
  const lines = [
    appeal.status === 'accepted' ? `### ✅ Accepted by ${by}` : `### ❌ Denied by ${by}`,
  ];
  const outcome = appealUnbanText(appeal, unban);
  if (outcome) lines.push(outcome);
  if (appeal.decisionReason) {
    lines.push(`**Reason:** ${clip(staffText(appeal.decisionReason), reasonMax)}`);
  }
  if (appeal.userNotified === true) lines.push('-# The user was told by DM.');
  if (appeal.userNotified === false) lines.push("-# I couldn't DM the user the decision.");
  return lines;
}

/**
 * The appeal as staff see it in the appeals channel: who, which ban, its reason and what they
 * wrote. Keep the controls while the unban is pending so staff can refresh a stale card.
 */
export function appealCard(
  appeal: Appeal,
  ban: ModerationCase,
  unban?: ModerationCase,
): ContainerBuilder {
  const head = [
    `## Ban appeal · case #${ban.id}`,
    `**User:** <@${appeal.userId}> (${appeal.userId})`,
    `**Banned:** ${at(ban.createdAt)} by <@${ban.actorId}>${ban.expiresAt ? `, until ${at(ban.expiresAt)}` : ''}`,
    `**Ban reason:** ${clip(staffText(ban.reason), reasonMax)}`,
    `**Appeal** (${at(appeal.createdAt)}):`,
  ].join('\n');
  const decision = decisionLines(appeal, unban).join('\n');
  // Escaping can double the user's text: it gets what the rest of the card leaves.
  const quoted = staffText(appeal.text)
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n');
  const room = cardTextMax - head.length - decision.length - 1;
  const accent =
    appeal.status === 'open'
      ? accents.brand
      : appeal.status === 'accepted'
        ? accents.win
        : accents.error;
  const container = card(accent, `${head}\n${clip(quoted, room)}`);
  if (decision) container.addTextDisplayComponents((t) => t.setContent(decision));
  if (appeal.status !== 'open' && unban?.status !== 'pending') return container;
  const cardId = {
    guildId: appeal.guildId,
    caseId: ban.id,
    publishToken: appeal.publishToken ?? undefined,
  };
  return container.addActionRowComponents(
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(encodeAppealId({ ...cardId, kind: 'accept' }))
        .setLabel('Accept and unban')
        .setStyle(ButtonStyle.Success),
      new ButtonBuilder()
        .setCustomId(encodeAppealId({ ...cardId, kind: 'deny' }))
        .setLabel('Deny')
        .setStyle(ButtonStyle.Danger),
    ),
  );
}

/** The DM that tells the user the decision. */
export function decisionDm(server: string, appeal: Appeal): MessageCreateOptions {
  const name = `**${serverName(server)}**`;
  const lines =
    appeal.status === 'accepted'
      ? [`Your appeal was accepted for the referenced ban from ${name}.`]
      : [`Your appeal of your ban from ${name} was denied.`];
  if (appeal.status === 'denied' && appeal.decisionReason) {
    lines.push(`**Reason:** ${staffText(appeal.decisionReason)}`);
  }
  lines.push(`-# Tincazz case #${appeal.caseId}`);
  return {
    ...cardReply(
      card(appeal.status === 'accepted' ? accents.win : accents.error, lines.join('\n')),
    ),
    allowedMentions: { parse: [] },
  };
}
