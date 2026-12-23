import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  type ContainerBuilder,
  FileBuilder,
  LabelBuilder,
  ModalBuilder,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  TextInputBuilder,
  TextInputStyle,
} from 'discord.js';
import { literalText, staffText } from '../moderation/staff-text.js';
import { accents, card, discordTime, longCard, serverName } from '../ui/index.js';
import { ticketLimits } from './config.js';
import { encodeTicketId, ticketAnswerInputId, ticketReasonInputId } from './custom-ids.js';
import type { Ticket, TicketAnswer, TicketCategory, TicketPanel, TicketQuestion } from './store.js';

/** Cuts `text` to `max` code points, with an ellipsis when it was longer. */
export function clip(text: string, max: number): string {
  const points = Array.from(text);
  return points.length > max ? `${points.slice(0, max - 1).join('')}…` : text;
}

/** A member's answer shown as typed: no heading, list, masked link or mention renders. */
const answerText = (text: string) =>
  literalText(text, { maskedLink: true, heading: true, bulletedList: true, numberedList: true });

const quoted = (text: string) =>
  text
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n');

/** The ticket's name in its thread or channel: `ticket-12-name`, within Discord's 100. */
export function ticketChannelName(id: number, username: string): string {
  const name = username
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
    .slice(0, 32);
  return name ? `ticket-${id}-${name}` : `ticket-${id}`;
}

/** The panel's button or menu label for a ticket type. */
const typeLabel = (category: Pick<TicketCategory, 'label'>) => clip(category.label, 80);

export function ticketPanelCard(
  panel: Pick<TicketPanel, 'guildId' | 'id' | 'title' | 'description' | 'style'>,
  categories: readonly TicketCategory[],
): ContainerBuilder {
  const text = [`## ${staffText(panel.title)}`];
  if (panel.description) text.push(staffText(panel.description));
  if (categories.length === 0) text.push('-# Tickets are not open here yet.');
  const container = longCard(accents.brand, text.join('\n'));
  if (categories.length === 0) return container;
  if (panel.style === 'menu') {
    const menu = new StringSelectMenuBuilder()
      .setCustomId(encodeTicketId({ kind: 'select', guildId: panel.guildId, panelId: panel.id }))
      .setPlaceholder('Pick what your ticket is about')
      .addOptions(
        categories.map((category) => {
          const option = new StringSelectMenuOptionBuilder()
            .setLabel(typeLabel(category))
            .setValue(String(category.id));
          if (category.description) option.setDescription(clip(category.description, 100));
          if (category.emoji) option.setEmoji(category.emoji);
          return option;
        }),
      );
    return container.addActionRowComponents(
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu),
    );
  }
  for (let start = 0; start < categories.length; start += ticketLimits.buttonsPerRow) {
    const buttons = categories.slice(start, start + ticketLimits.buttonsPerRow).map((category) => {
      const button = new ButtonBuilder()
        .setCustomId(
          encodeTicketId({
            kind: 'open',
            guildId: panel.guildId,
            panelId: panel.id,
            categoryId: category.id,
          }),
        )
        .setLabel(typeLabel(category))
        .setStyle(ButtonStyle.Primary);
      if (category.emoji) button.setEmoji(category.emoji);
      return button;
    });
    container.addActionRowComponents(new ActionRowBuilder<ButtonBuilder>().addComponents(buttons));
  }
  return container;
}

export interface HeaderFacts {
  ticket: Pick<
    Ticket,
    | 'guildId'
    | 'id'
    | 'openerId'
    | 'status'
    | 'claimedBy'
    | 'createdAt'
    | 'closedAt'
    | 'closedBy'
    | 'closeReason'
  >;
  /** The ticket type's label; its type may have been deleted since. */
  label: string;
  welcome: string | null;
  staffRoleIds: readonly string[];
  answers: readonly TicketAnswer[];
}

/** Whether a ticket's close has been decided: it shows as closed while it is being finished. */
const isClosed = ({ status }: Pick<Ticket, 'status'>) =>
  status === 'closing' || status === 'closed';

/** Who closed a ticket, for its cards: a member, or the bot on its own. */
function closedLine(ticket: HeaderFacts['ticket']): string {
  const when = ticket.closedAt ? ` ${discordTime(ticket.closedAt)}` : '';
  const by = ticket.closedBy ? ` by <@${ticket.closedBy}>` : '';
  const reason = ticket.closeReason ? `\nReason: ${staffText(ticket.closeReason)}` : '';
  return `🔒 Closed${by}${when}${reason}`;
}

/**
 * A ticket's first message: who opened it and why, its staff (the mention adds them to a thread),
 * the welcome text and form answers, and Claim or Unclaim and Close while it is open.
 */
export function ticketHeaderCard(facts: HeaderFacts): ContainerBuilder {
  const { ticket } = facts;
  const lines = [
    `## 🎫 Ticket #${ticket.id} · ${staffText(facts.label)}`,
    `Opened by <@${ticket.openerId}> ${discordTime(ticket.createdAt)}`,
  ];
  if (facts.staffRoleIds.length > 0) {
    lines.push(`Staff: ${facts.staffRoleIds.map((id) => `<@&${id}>`).join(' ')}`);
  }
  if (facts.welcome) lines.push('', staffText(facts.welcome));
  for (const { question, answer } of facts.answers) {
    lines.push('', `**${staffText(question)}**`, quoted(answer ? answerText(answer) : '-'));
  }
  if (ticket.claimedBy) lines.push('', `🙋 Claimed by <@${ticket.claimedBy}>`);
  const closed = isClosed(ticket);
  if (closed) lines.push('', closedLine(ticket));
  const container = longCard(closed ? accents.loss : accents.brand, lines.join('\n'));
  if (closed) return container;
  const ref = { guildId: ticket.guildId, ticketId: ticket.id };
  const claim = ticket.claimedBy
    ? new ButtonBuilder()
        .setCustomId(encodeTicketId({ kind: 'unclaim', ...ref }))
        .setLabel('Unclaim')
        .setStyle(ButtonStyle.Secondary)
    : new ButtonBuilder()
        .setCustomId(encodeTicketId({ kind: 'claim', ...ref }))
        .setLabel('Claim')
        .setEmoji('🙋')
        .setStyle(ButtonStyle.Success);
  const close = new ButtonBuilder()
    .setCustomId(encodeTicketId({ kind: 'close', ...ref }))
    .setLabel('Close')
    .setEmoji('🔒')
    .setStyle(ButtonStyle.Danger);
  return container.addActionRowComponents(
    new ActionRowBuilder<ButtonBuilder>().addComponents(claim, close),
  );
}

/** Posted in a ticket as it closes, with what happens to it next. */
export function ticketClosedCard(ticket: HeaderFacts['ticket'], next: string): ContainerBuilder {
  return card(accents.loss, `${closedLine(ticket)}\n-# ${next}`);
}

export interface TranscriptFacts {
  ticket: Ticket;
  label: string;
  messages: number;
  truncated: boolean;
  fileName: string;
}

/** The summary card a transcript file is posted with, in the transcript channel. */
export function ticketTranscriptCard(facts: TranscriptFacts): ContainerBuilder {
  const { ticket } = facts;
  const lines = [
    `### 🎫 Ticket #${ticket.id} · ${staffText(facts.label)}`,
    `Opened by <@${ticket.openerId}> · \`${ticket.openerId}\` ${discordTime(ticket.createdAt)}`,
    closedLine(ticket),
  ];
  if (ticket.claimedBy) lines.push(`Claimed by <@${ticket.claimedBy}>`);
  lines.push(
    `${facts.messages} message${facts.messages === 1 ? '' : 's'}${facts.truncated ? ' (the transcript stops early)' : ''}`,
  );
  return longCard(accents.loss, lines.join('\n')).addFileComponents(
    new FileBuilder().setURL(`attachment://${facts.fileName}`),
  );
}

/** The DM telling an opener their ticket closed, with its transcript when there is one. */
export function ticketClosedDm(
  server: string,
  ticket: Pick<Ticket, 'id' | 'closeReason'>,
  label: string,
  fileName?: string,
): ContainerBuilder {
  const lines = [
    `### Your ticket in ${serverName(server)} was closed`,
    `Ticket #${ticket.id} · ${staffText(label)}`,
  ];
  if (ticket.closeReason) lines.push(`Reason: ${staffText(ticket.closeReason)}`);
  if (fileName) lines.push('-# The transcript of the ticket is attached.');
  const container = longCard(accents.loss, lines.join('\n'));
  return fileName
    ? container.addFileComponents(new FileBuilder().setURL(`attachment://${fileName}`))
    : container;
}

/** A ticket type's intake form, shown before the ticket opens. */
export function ticketFormModal(
  customId: string,
  category: Pick<TicketCategory, 'label'>,
  questions: readonly TicketQuestion[],
): ModalBuilder {
  return new ModalBuilder()
    .setCustomId(customId)
    .setTitle(clip(category.label, 45))
    .addLabelComponents(
      questions.map((question) => {
        const input = new TextInputBuilder()
          .setCustomId(ticketAnswerInputId(question.position))
          .setStyle(question.style === 'short' ? TextInputStyle.Short : TextInputStyle.Paragraph)
          .setRequired(question.required)
          .setMaxLength(
            question.style === 'short'
              ? ticketLimits.shortAnswerMax
              : ticketLimits.paragraphAnswerMax,
          );
        if (question.placeholder) input.setPlaceholder(question.placeholder);
        return new LabelBuilder().setLabel(question.label).setTextInputComponent(input);
      }),
    );
}

/** The close form: an optional reason, kept on the ticket and shown in its transcript. */
export function ticketCloseModal(ticket: Pick<Ticket, 'guildId' | 'id'>): ModalBuilder {
  return new ModalBuilder()
    .setCustomId(encodeTicketId({ kind: 'reason', guildId: ticket.guildId, ticketId: ticket.id }))
    .setTitle(`Close ticket #${ticket.id}`)
    .addLabelComponents(
      new LabelBuilder()
        .setLabel('Reason')
        .setDescription('Optional: shown in the transcript and told to the member')
        .setTextInputComponent(
          new TextInputBuilder()
            .setCustomId(ticketReasonInputId)
            .setStyle(TextInputStyle.Paragraph)
            .setRequired(false)
            .setMaxLength(ticketLimits.reasonMax),
        ),
    );
}

/** A short list of a member's open tickets, for the refusal at their limit. */
export function openTicketsText(found: readonly Pick<Ticket, 'id' | 'channelId'>[]): string {
  return found
    .map((ticket) => (ticket.channelId ? `<#${ticket.channelId}>` : `#${ticket.id} (opening)`))
    .join(', ');
}
