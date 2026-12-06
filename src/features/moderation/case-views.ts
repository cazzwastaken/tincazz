import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  type Guild,
  type GuildMember,
  MessageFlags,
} from 'discord.js';
import type { Db } from '../../db/index.js';
import {
  type HistoryCursor,
  hasImportedCases,
  historyPage,
  laterCases,
  type ModerationCase,
  warningReversal,
} from './cases.js';
import { encodeHistoryId } from './custom-ids.js';
import { isEscalationCase } from './escalation-rules.js';
import { readableDynoSources } from './import-source.js';
import { staffText } from './staff-text.js';

const noReason = 'No reason provided.';

export const noCase = 'There is no case with that number in this server.';

export interface PrivateCaseView {
  content: string;
  components?: ActionRowBuilder<ButtonBuilder>[];
  flags?: MessageFlags.SuppressEmbeds;
}

/** How each stored status reads to staff. */
export const statusLabels: Record<ModerationCase['status'], string> = {
  pending: 'in progress',
  applied: 'applied',
  failed: 'failed',
  unknown: 'unconfirmed',
};

const channelActions: ReadonlySet<ModerationCase['action']> = new Set([
  'purge',
  'slowmode',
  'lock',
  'unlock',
]);

/** A user as a mention with their ID, which stays readable for someone who left. */
export const userText = (id: string) => `<@${id}> (\`${id}\`)`;

/** The case's target: a channel for channel actions, a user otherwise. */
export function targetText(entry: Pick<ModerationCase, 'action' | 'targetId'>): string {
  const { action, targetId } = entry;
  return channelActions.has(action) ? `<#${targetId}> (\`${targetId}\`)` : userText(targetId);
}

/** The reply to a repeated interaction that already reserved a case. */
export function previousReceipt(entry: ModerationCase): string {
  const text = `This interaction already has case #${entry.id} (**${statusLabels[entry.status]}**).`;
  return entry.status === 'unknown' || entry.status === 'pending'
    ? `${text} Check Discord’s audit log before trying again.`
    : text;
}

export function showCase(db: Db, entry: ModerationCase): string {
  const lines = [
    `**Case #${entry.id} — ${entry.action.replaceAll('-', ' ')}**`,
    `**Status:** ${statusLabels[entry.status]}`,
    `**Target:** ${targetText(entry)}`,
    `**Moderator:** ${userText(entry.actorId)}`,
    `**Recorded:** <t:${Math.floor(entry.createdAt / 1000)}:f>`,
  ];
  if (entry.importChannelId !== null) {
    lines.push(`**Source:** Dyno import from <#${entry.importChannelId}> (history only)`);
  }
  if (entry.expiresAt !== null)
    lines.push(`**Expires:** <t:${Math.floor(entry.expiresAt / 1000)}:f>`);
  if (entry.relatedCaseId !== null) lines.push(`**Related case:** #${entry.relatedCaseId}`);
  if (isEscalationCase(entry)) {
    lines.push('**Automatic:** triggered by a warning escalation rule after the related warning');
  }
  if (entry.action === 'warn' && entry.importChannelId === null) {
    const reversal = warningReversal(db, entry.guildId, entry.id);
    if (reversal) lines.push(`**Revoked by:** case #${reversal.id}`);
    for (const later of laterCases(db, entry.guildId, entry.id)) {
      // With its status, so a refused or unconfirmed escalation doesn't read as applied.
      if (later.action !== 'revoke-warning') {
        lines.push(`**Escalated to:** case #${later.id} (${statusLabels[later.status]})`);
      }
    }
  }
  if (entry.action === 'ban' && entry.importChannelId === null) {
    // A later case may have changed this ban's expiry or lifted it.
    for (const later of laterCases(db, entry.guildId, entry.id)) {
      if (later.action === 'ban') lines.push(`**Ban changed by:** case #${later.id}`);
      if (later.action === 'unban') {
        lines.push(
          later.status === 'applied'
            ? `**Lifted by:** case #${later.id}`
            : `**Unban attempt:** case #${later.id} (${statusLabels[later.status]})`,
        );
      }
    }
  }
  const text = staffText(entry.reason);
  lines.push(`**${entry.action === 'note' ? 'Staff note' : 'Reason'}:** ${text}`);
  if (entry.status === 'pending' || entry.status === 'unknown') {
    lines.push('The Discord result is not confirmed. Check its audit log before trying again.');
  }
  return lines.join('\n');
}

const reasonLength = 80;

/** A reason for one history line: clipped so ten lines always fit in one message. */
function clippedReason(reason: string): string {
  const chars = [...reason.replace(/\s+/gu, ' ').trim()];
  // Escaping can double the text, so clip the raw text until the escaped form fits.
  for (let keep = reasonLength; keep > 0; keep -= 10) {
    const text = staffText(chars.slice(0, keep).join('')) + (chars.length > keep ? '…' : '');
    if (text.length <= reasonLength + 1) return text;
  }
  return '…';
}

function historyLine(db: Db, entry: ModerationCase): string {
  const revoked =
    entry.importChannelId === null &&
    entry.action === 'warn' &&
    entry.status === 'applied' &&
    warningReversal(db, entry.guildId, entry.id);
  const status =
    entry.importChannelId !== null
      ? 'Dyno import'
      : revoked
        ? 'revoked'
        : statusLabels[entry.status];
  // A note's text stays in the case; history only says one exists.
  const why =
    entry.action === 'note'
      ? '*(note text in the case)*'
      : entry.reason === noReason
        ? '*(no reason)*'
        : clippedReason(entry.reason);
  const until =
    entry.expiresAt === null ? '' : ` · until <t:${Math.floor(entry.expiresAt / 1000)}:d>`;
  return `#${entry.id} · ${entry.action.replaceAll('-', ' ')} · ${status} · <@${entry.actorId}> · <t:${Math.floor(entry.createdAt / 1000)}:d>${until} · ${why}`;
}

/** A private `/mod history` page with Older and Newer buttons. */
export async function showHistory(
  db: Db,
  guild: Guild,
  actor: GuildMember,
  targetId: string,
  activeWarnings: boolean,
  cursor?: HistoryCursor,
): Promise<PrivateCaseView> {
  const readableImports =
    !activeWarnings && hasImportedCases(db, guild.id, targetId)
      ? await readableDynoSources(guild, actor)
      : undefined;
  const page = historyPage(db, guild.id, targetId, { activeWarnings, cursor, readableImports });
  const kind = activeWarnings ? 'active warnings' : 'cases';
  if (!page.entries.length) {
    const which = cursor ? (cursor.direction === 'older' ? 'older ' : 'newer ') : '';
    return { content: `No ${which}${kind} for ${userText(targetId)}.`, components: [] };
  }
  const content = [
    `**${activeWarnings ? 'Active warnings' : 'Moderation history'} for ${userText(targetId)}**`,
    ...page.entries.map((entry) => historyLine(db, entry)),
    '-# Open one with `/mod case`.',
  ].join('\n');
  const flags = page.entries.some((entry) => entry.importChannelId !== null)
    ? MessageFlags.SuppressEmbeds
    : undefined;
  if (!page.older && !page.newer) return { content, components: [], flags };
  const button = (direction: HistoryCursor['direction'], at: ModerationCase, enabled: boolean) =>
    new ButtonBuilder()
      .setCustomId(encodeHistoryId({ direction, targetId, cursor: at.id, activeWarnings }))
      .setLabel(direction === 'older' ? 'Older' : 'Newer')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(!enabled);
  const newest = page.entries[0] as ModerationCase;
  const oldest = page.entries.at(-1) as ModerationCase;
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    button('newer', newest, page.newer),
    button('older', oldest, page.older),
  );
  return { content, components: [row], flags };
}
