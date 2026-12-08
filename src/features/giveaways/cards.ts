import {
  type APIMessageTopLevelComponent,
  ComponentType,
  type ContainerBuilder,
  escapeMarkdown,
  messageLink,
} from 'discord.js';
import { accents, card, discordTime } from '../ui/index.js';
import { giveaway } from './config.js';
import type { Giveaway } from './store.js';

/** The marker a giveaway card carries, so a posted card can be recognised when read back. */
export const giveawayMarker = (id: number) => `-# Giveaway #${id}`;

/** A posted message, as the pieces a card is read back from. */
export interface PostedCard {
  embeds?: readonly { footer?: { text?: string } }[];
  components?: readonly APIMessageTopLevelComponent[];
}

/** Whether a posted message shows this giveaway as a card. */
export function hasGiveawayCard(message: PostedCard, id: number): boolean {
  const marker = giveawayMarker(id);
  for (const component of message.components ?? []) {
    if (component.type !== ComponentType.Container) continue;
    for (const child of component.components) {
      if (child.type === ComponentType.TextDisplay && child.content === marker) return true;
    }
  }
  return false;
}
/**
 * Whether a posted message shows this giveaway, as a card or as the embed an older version
 * posted. A giveaway already out there as an embed still counts as published.
 */
export function showsGiveaway(message: PostedCard, id: number): boolean {
  if (hasGiveawayCard(message, id)) return true;
  return (message.embeds ?? []).some((embed) => embed.footer?.text === `Giveaway #${id}`);
}

/** The public giveaway post: what it is, who hosts it and when it draws. */
export function giveawayCard(row: Giveaway, entryCount: number): ContainerBuilder {
  if (row.status === 'cancelled') {
    return card(
      accents.loss,
      '### Giveaway cancelled',
      `## ${escapeMarkdown(row.prize)}`,
      'Staff cancelled this giveaway before the draw.',
      giveawayMarker(row.id),
    );
  }
  const ended = row.status === 'ended';
  const lines = [
    ended ? '### 🏆 Giveaway ended' : '### 🎁 Tincazz giveaway',
    `## ${escapeMarkdown(row.prize)}`,
    ended
      ? row.winnerId
        ? 'Congratulations! Contact the host to claim your prize.'
        : 'No one eligible entered before the draw.'
      : `React with ${giveaway.emoji} to enter. Remove your reaction to withdraw. Entries are read when the draw runs.`,
    `**Host:** <@${row.hostId}> · **Entries:** ${entryCount.toLocaleString('en-US')}`,
    ended
      ? `**Winner:** ${row.winnerId ? `<@${row.winnerId}>` : 'No winner'}`
      : `**Earliest draw:** ${row.endsAt === null ? 'Time will appear shortly' : discordTime(row.endsAt)}`,
  ];
  if (ended && row.drawnAt !== null) {
    lines.push(`**Drawn:** <t:${Math.floor(row.drawnAt / 1000)}:f>`);
  }
  lines.push(giveawayMarker(row.id));
  return card(ended ? (row.winnerId ? accents.gold : accents.loss) : accents.brand, ...lines);
}

const giveawaysPerPage = 8;

/** The list of the giveaways a member can see, one page at a time. */
export function giveawayList(rows: Giveaway[], page: number, now: number): ContainerBuilder {
  if (rows.length === 0) {
    return card(
      accents.brand,
      '## 🎁 Current giveaways',
      'There are no active giveaways in the channels you can read.',
    );
  }

  const totalPages = Math.ceil(rows.length / giveawaysPerPage);
  if (page > totalPages) {
    return card(
      accents.brand,
      '## 🎁 Current giveaways',
      `This server has ${totalPages} page${totalPages === 1 ? '' : 's'} of current giveaways you can see.`,
    );
  }

  const start = (page - 1) * giveawaysPerPage;
  const listed = rows.slice(start, start + giveawaysPerPage).map((row) => {
    const ending =
      row.accessFailures > 0
        ? 'Bot access blocked. Restore its channel permissions to resume.'
        : row.endsAt !== null && row.endsAt > now
          ? `Earliest draw ${discordTime(row.endsAt)}`
          : 'Draw pending';
    const link = row.messageId
      ? ` · [View post](${messageLink(row.channelId, row.messageId, row.guildId)})`
      : '';
    const entries =
      row.entryCount === null
        ? 'Updating entry count'
        : `${row.entryCount.toLocaleString('en-US')} ${row.entryCount === 1 ? 'entry' : 'entries'}`;
    return `### #${row.id} · ${escapeMarkdown(row.prize)}\nHosted by <@${row.hostId}> · ${entries}\n${ending}${link}`;
  });
  return card(
    accents.brand,
    '## 🎁 Current giveaways',
    ...listed,
    `-# Page ${page} of ${totalPages}`,
  );
}
