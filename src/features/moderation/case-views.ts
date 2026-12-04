import { escapeMarkdown } from 'discord.js';
import type { Db } from '../../db/index.js';
import { listActiveWarnings, listCases, type ModerationCase, warningReversal } from './cases.js';

export const noCase = 'There is no case with that number in this server.';

/** The reply to a repeated interaction that already reserved a case. */
export function previousReceipt(entry: ModerationCase): string {
  const text = `This interaction already has case #${entry.id} (**${entry.status}**).`;
  return entry.status === 'unknown' || entry.status === 'pending'
    ? `${text} Check Discord’s audit log before trying again.`
    : text;
}

export function showCase(db: Db, entry: ModerationCase): string {
  const lines = [
    `**Case #${entry.id} — ${entry.action.replaceAll('-', ' ')}**`,
    `**Status:** ${entry.status}`,
    `**Target:** \`${entry.targetId}\``,
    `**Moderator:** \`${entry.actorId}\``,
    `**Recorded:** <t:${Math.floor(entry.createdAt / 1000)}:f>`,
  ];
  if (entry.expiresAt !== null)
    lines.push(`**Expires:** <t:${Math.floor(entry.expiresAt / 1000)}:f>`);
  if (entry.relatedCaseId !== null) lines.push(`**Related case:** #${entry.relatedCaseId}`);
  if (entry.action === 'warn') {
    const reversal = warningReversal(db, entry.guildId, entry.id);
    if (reversal) lines.push(`**Revoked by:** case #${reversal.id}`);
  }
  const text = escapeMarkdown(entry.reason.replaceAll('<', '‹'), { maskedLink: true });
  lines.push(`**${entry.action === 'note' ? 'Staff note' : 'Reason'}:** ${text}`);
  if (entry.status === 'pending' || entry.status === 'unknown') {
    lines.push('The Discord result is not confirmed. Check its audit log before trying again.');
  }
  return lines.join('\n');
}

export function showHistory(
  db: Db,
  guildId: string,
  targetId: string,
  before: number | null,
  activeWarnings: boolean,
) {
  const list = activeWarnings ? listActiveWarnings : listCases;
  const entries = list(db, guildId, targetId, before ?? undefined);
  if (!entries.length) {
    const kind = activeWarnings ? 'active warnings' : 'cases';
    return `No ${before === null ? '' : 'earlier '}${kind} for \`${targetId}\`.`;
  }
  const lines = [
    `**${activeWarnings ? 'Active warnings' : 'Moderation history'} for \`${targetId}\`**`,
    ...entries.map(
      (entry) =>
        `#${entry.id} · ${entry.action.replaceAll('-', ' ')} · ${entry.status} · <t:${Math.floor(entry.createdAt / 1000)}:d>`,
    ),
    'Use `/mod case` to read a specific case.',
  ];
  const oldest = entries.at(-1);
  if (entries.length === 10 && oldest) {
    const filter = activeWarnings ? ' active-warnings:true' : '';
    lines.push(
      `For earlier cases, run \`/mod history user-id:${targetId} before:${oldest.id}${filter}\`.`,
    );
  }
  return lines.join('\n');
}
