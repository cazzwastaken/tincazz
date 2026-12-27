import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  type ContainerBuilder,
  type Guild,
  type GuildMember,
  MessageFlags,
} from 'discord.js';
import type { Db } from '../../db/index.js';
import { appealCaseLines } from '../appeals/cards.js';
import { getAppeal } from '../appeals/store.js';
import { accents, card } from '../ui/index.js';
import { type CaseEdit, caseEdits, correctedReasons } from './case-edits.js';
import {
  type HistoryCursor,
  hasImportedCases,
  historyPage,
  isMassBanCase,
  laterCases,
  type ModerationCase,
  warningReversal,
} from './cases.js';
import { encodeHistoryId } from './custom-ids.js';
import { isEscalationCase } from './escalation-rules.js';
import { readableDynoSources } from './import-source.js';
import { clipEscaped, staffText } from './staff-text.js';

const noReason = 'No reason provided.';

export const noCase = 'There is no case with that number in this server.';

/**
 * A private reply to staff, as a Components V2 card.
 *
 * The card keeps its action rows inside its container, so a caller spreads the whole view into an
 * edit without merging anything: `{ ...view, allowedMentions: { parse: [] } }` is already a valid
 * message payload. Every view carries the Components V2 flag, so an edit of an earlier card stays
 * a card: Discord never drops that flag from a message.
 */
export interface PrivateCaseView {
  /** The card, with its action rows inside it. */
  components: ContainerBuilder[];
  /** Set, so Discord renders the message as Components V2. */
  flags: MessageFlags.IsComponentsV2;
}

/** A short private answer as a card, for a refusal or a notice that is not a case. */
export function caseNotice(text: string, accent: number = accents.brand): PrivateCaseView {
  return { components: [card(accent, text)], flags: MessageFlags.IsComponentsV2 };
}

/** How each stored status reads to staff. */
export const statusLabels: Record<ModerationCase['status'], string> = {
  pending: 'in progress',
  applied: 'applied',
  failed: 'failed',
  unknown: 'unconfirmed',
};

/** The accent of a case card: how the case ended is what staff look at first. */
const statusAccents: Record<ModerationCase['status'], number> = {
  applied: accents.win,
  failed: accents.error,
  unknown: accents.gold,
  pending: accents.gold,
};

const channelActions = ['purge', 'slowmode', 'lock', 'unlock'] as const;

/** Whether the case's target is a channel, not a user. */
export function isChannelCase(
  action: ModerationCase['action'],
): action is (typeof channelActions)[number] {
  return (channelActions as readonly string[]).includes(action);
}

/** A user as a mention with their ID, which stays readable for someone who left. */
export const userText = (id: string) => `<@${id}> (\`${id}\`)`;

/** The case's target: a channel for channel actions, a user otherwise. */
export function targetText(entry: Pick<ModerationCase, 'action' | 'targetId'>): string {
  const { action, targetId } = entry;
  return isChannelCase(action) ? `<#${targetId}> (\`${targetId}\`)` : userText(targetId);
}

/** The reply to a repeated interaction that already reserved a case. */
export function previousReceipt(entry: ModerationCase): string {
  const text = `This interaction already has case #${entry.id} (**${statusLabels[entry.status]}**).`;
  return entry.status === 'unknown' || entry.status === 'pending'
    ? `${text} Check Discord’s audit log before trying again.`
    : text;
}

/** Discord's limit for the text of one message, across every text block of a card. */
const cardTextMax = 4000;

/**
 * The current reason of a corrected case, who corrected it and when, and the original. With room,
 * each correction in between keeps the start of its text; only the original is ever cut, when
 * `room` runs out.
 */
function editedTexts(entry: ModerationCase, edits: readonly CaseEdit[], room: number): string[] {
  const label = entry.action === 'note' ? 'Staff note' : 'Reason';
  const current = `**${label} (edited):** ${staffText(edits.at(-1)?.reason ?? entry.reason)}`;
  const list = (texts: boolean) =>
    edits
      .map(({ actorId, createdAt, reason }, index) => {
        const text = texts && index < edits.length - 1 ? `: ${clippedReason(reason)}` : '';
        return `**Edit ${index + 1}:** <@${actorId}> <t:${Math.floor(createdAt / 1000)}:f>${text}`;
      })
      .join('\n');
  const head = `**Original ${label.toLowerCase()}:** `;
  const original = staffText(entry.reason);
  const left = room - current.length - head.length;
  const full = list(true);
  const history = full.length + original.length <= left ? full : list(false);
  return [
    current,
    `${head}${clipEscaped(original, Math.max(left - history.length, 100))}\n${history}`,
  ];
}

/** The private card of one case: what happened, to whom, and whether Discord applied it. */
export function showCase(db: Db, entry: ModerationCase): PrivateCaseView {
  const details = [`**Status:** ${statusLabels[entry.status]}`];
  if (entry.importChannelId !== null) {
    details.push(`**Source:** Dyno import from <#${entry.importChannelId}> (history only)`);
  }
  details.push(
    `**Target:** ${targetText(entry)}`,
    `**Moderator:** ${userText(entry.actorId)}`,
    `**Recorded:** <t:${Math.floor(entry.createdAt / 1000)}:f>`,
  );
  if (entry.expiresAt !== null)
    details.push(`**Expires:** <t:${Math.floor(entry.expiresAt / 1000)}:f>`);
  if (entry.relatedCaseId !== null) details.push(`**Related case:** #${entry.relatedCaseId}`);
  if (isEscalationCase(entry)) {
    details.push('**Automatic:** triggered by a warning escalation rule after the related warning');
  }
  if (isMassBanCase(entry)) {
    details.push('**Mass ban:** from a `/raid ban` list; no DM or **Appeal** button was sent');
  }
  if (entry.action === 'warn' && entry.importChannelId === null) {
    const reversal = warningReversal(db, entry.guildId, entry.id);
    if (reversal) details.push(`**Revoked by:** case #${reversal.id}`);
    for (const later of laterCases(db, entry.guildId, entry.id)) {
      // With its status, so a refused or unconfirmed escalation doesn't read as applied.
      if (later.action !== 'revoke-warning') {
        details.push(`**Escalated to:** case #${later.id} (${statusLabels[later.status]})`);
      }
    }
  }
  if (entry.action === 'ban' && entry.importChannelId === null) {
    // A later case may have changed this ban's expiry or lifted it.
    for (const later of laterCases(db, entry.guildId, entry.id)) {
      if (later.action === 'ban') details.push(`**Ban changed by:** case #${later.id}`);
      if (later.action === 'unban') {
        details.push(
          later.status === 'applied'
            ? `**Lifted by:** case #${later.id}`
            : `**Unban attempt:** case #${later.id} (${statusLabels[later.status]})`,
        );
      }
    }
    const appeal = getAppeal(db, entry.guildId, entry.id);
    if (appeal) details.push(...appealCaseLines(appeal));
  }
  const texts = [`## Case #${entry.id} — ${entry.action.replaceAll('-', ' ')}`, details.join('\n')];
  const unconfirmed =
    entry.status === 'pending' || entry.status === 'unknown'
      ? ['⚠️ The Discord result is not confirmed. Check its audit log before trying again.']
      : [];
  const edits = caseEdits(db, entry.guildId, entry.id);
  if (edits.length === 0) {
    texts.push(
      `**${entry.action === 'note' ? 'Staff note' : 'Reason'}:** ${staffText(entry.reason)}`,
    );
  } else {
    // One spare for the line break between the original and the edits.
    const used = [...texts, ...unconfirmed].reduce((sum, text) => sum + text.length, 1);
    texts.push(...editedTexts(entry, edits, cardTextMax - used));
  }
  texts.push(...unconfirmed);
  return {
    components: [card(statusAccents[entry.status], ...texts)],
    flags: MessageFlags.IsComponentsV2,
  };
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

function historyLine(db: Db, entry: ModerationCase, corrected: string | undefined): string {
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
  const reason = corrected ?? entry.reason;
  const why =
    (entry.action === 'note'
      ? '*(note text in the case)*'
      : reason === noReason
        ? '*(no reason)*'
        : clippedReason(reason)) + (corrected === undefined ? '' : ' *(edited)*');
  const until =
    entry.expiresAt === null ? '' : ` · until <t:${Math.floor(entry.expiresAt / 1000)}:d>`;
  return `#${entry.id} · ${entry.action.replaceAll('-', ' ')} · ${status} · <@${entry.actorId}> · <t:${Math.floor(entry.createdAt / 1000)}:d>${until} · ${why}`;
}

/** A private `/history` page: the cases, with Older and Newer buttons under them. */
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
    return caseNotice(`No ${which}${kind} for ${userText(targetId)}.`);
  }
  const corrected = correctedReasons(
    db,
    guild.id,
    page.entries.map(({ id }) => id),
  );
  const container = card(
    accents.brand,
    `## ${activeWarnings ? 'Active warnings' : 'Moderation history'} for ${userText(targetId)}`,
    page.entries.map((entry) => historyLine(db, entry, corrected.get(entry.id))).join('\n'),
    '-# Open one with `/case`.',
  );
  if (page.older || page.newer) {
    const newest = page.entries[0] as ModerationCase;
    const oldest = page.entries.at(-1) as ModerationCase;
    const newer = new ButtonBuilder()
      .setCustomId(
        encodeHistoryId({ direction: 'newer', targetId, cursor: newest.id, activeWarnings }),
      )
      .setLabel('Newer')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(!page.newer);
    const older = new ButtonBuilder()
      .setCustomId(
        encodeHistoryId({ direction: 'older', targetId, cursor: oldest.id, activeWarnings }),
      )
      .setLabel('Older')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(!page.older);
    container.addActionRowComponents(
      new ActionRowBuilder<ButtonBuilder>().addComponents(newer, older),
    );
  }
  return { components: [container], flags: MessageFlags.IsComponentsV2 };
}
