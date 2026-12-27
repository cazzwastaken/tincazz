import { container } from '@sapphire/framework';
import {
  type ButtonInteraction,
  MessageFlags,
  type ModalSubmitInteraction,
  type StringSelectMenuInteraction,
} from 'discord.js';
import { accents, card, cardReply, errorReply } from '../ui/index.js';
import {
  type ActionResult,
  claimTicket,
  ticketActionRefusal,
  ticketActor,
  unclaimTicket,
} from './actions.js';
import { ticketCloseModal, ticketFormModal } from './cards.js';
import { type CloseResult, closeTicket, ticketAlreadyClosed, ticketClosing } from './close.js';
import { encodeTicketId, ticketReasonInputId } from './custom-ids.js';
import { closeGoneTickets } from './gone.js';
import { type OpenResult, openRefusal, openTarget, openTicket, readTicketAnswers } from './open.js';
import { getTicket, type Ticket, ticketQuestionList } from './store.js';

/**
 * What the ticket buttons, menu and forms do, kept out of `interaction-handlers/` so the handlers
 * stay thin. Refusals are private; what staff do in a ticket is said there for everyone in it.
 */

type PanelInteraction = ButtonInteraction | StringSelectMenuInteraction;

const openReply = (result: OpenResult) =>
  cardReply(
    result.ok
      ? card(accents.win, `Your ticket is open: <#${result.channelId}>`)
      : card(accents.error, result.reason),
  );

export const pressAgain =
  'Your earlier ticket was deleted, so it no longer counts. Choose the ticket type again to open a new one.';

/** A text input's value, or null when Discord left it out (an unfilled optional one). */
function inputValue(interaction: ModalSubmitInteraction, customId: string): string | null {
  try {
    return interaction.fields.getTextInputValue(customId);
  } catch {
    return null;
  }
}

/**
 * A panel button or menu choice: shows the type's form, or opens the ticket at once. At the
 * member's limit it defers first, since one of their tickets may be deleted and only Discord can
 * say: `openTicket` checks, and a type with a form, which can't follow a deferred reply, is checked
 * here and asks for another press.
 */
export async function startTicket(
  interaction: PanelInteraction,
  panelId: number,
  categoryId: number,
): Promise<unknown> {
  const guild = interaction.guild;
  if (!guild) return;
  const { db } = container;
  const target = openTarget(db, guild.id, panelId, categoryId);
  if (typeof target === 'string') return interaction.reply(errorReply(target));
  const checkRefusal = () =>
    openRefusal(
      db,
      target.category,
      interaction.user.id,
      interaction.memberPermissions,
      Date.now(),
    );
  const refusal = checkRefusal();
  if (refusal && !refusal.full) return interaction.reply(errorReply(refusal.reason));
  const questions = ticketQuestionList(db, guild.id, categoryId);
  if (!refusal && questions.length > 0) {
    const formId = encodeTicketId({ kind: 'form', guildId: guild.id, panelId, categoryId });
    return interaction.showModal(ticketFormModal(formId, target.category, questions));
  }
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  if (refusal?.full && questions.length > 0) {
    await closeGoneTickets(db, refusal.full, Date.now());
    const reason = checkRefusal()?.reason ?? pressAgain;
    return interaction.editReply(openReply({ ok: false, reason }));
  }
  const result = await openTicket(
    db,
    {
      guild,
      user: interaction.user,
      panelId,
      categoryId,
      creationId: interaction.id,
      answers: [],
      permissions: interaction.memberPermissions,
    },
    Date.now(),
  );
  return interaction.editReply(openReply(result));
}

/** A ticket type's form: opens the ticket with the answers. */
export async function submitTicketForm(
  interaction: ModalSubmitInteraction,
  panelId: number,
  categoryId: number,
): Promise<unknown> {
  const guild = interaction.guild;
  if (!guild) return;
  const { db } = container;
  const questions = ticketQuestionList(db, guild.id, categoryId);
  const answers = readTicketAnswers(questions, (id) => inputValue(interaction, id));
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const result = await openTicket(
    db,
    {
      guild,
      user: interaction.user,
      panelId,
      categoryId,
      creationId: interaction.id,
      answers,
      permissions: interaction.memberPermissions,
    },
    Date.now(),
  );
  return interaction.editReply(openReply(result));
}

/** A staff action's outcome, said in the ticket for everyone in it. */
export function ticketActionReply(result: ActionResult) {
  return {
    ...cardReply(card(result.ok ? accents.brand : accents.error, result.text)),
    allowedMentions: { users: result.ok ? (result.ping ?? []) : [] },
  };
}

/** A close's outcome, for the member who closed the ticket. */
export const ticketCloseReply = (closed: CloseResult) =>
  cardReply(closed.ok ? card(accents.brand, closed.text) : card(accents.error, closed.reason));

export const notThisTicket =
  "This isn't that ticket's thread or channel: use the buttons on the ticket's own first message.";

/** Why a control used in `channelId` does nothing: its ticket isn't open, or is elsewhere. */
function controlRefusal(
  ticket: Pick<Ticket, 'status' | 'channelId'> | undefined,
  channelId: string | null,
): string | undefined {
  if (ticket?.status === 'closing') return ticketClosing;
  if (ticket?.status !== 'open') return ticketAlreadyClosed;
  return ticket.channelId === channelId ? undefined : notThisTicket;
}

/** Claim, Unclaim or Close on a ticket's first message; Close asks for a reason first. */
export async function ticketControl(
  interaction: ButtonInteraction,
  kind: 'claim' | 'unclaim' | 'close',
  ticketId: number,
): Promise<unknown> {
  const guild = interaction.guild;
  if (!guild) return;
  const { db } = container;
  const ticket = getTicket(db, guild.id, ticketId);
  const misplaced = controlRefusal(ticket, interaction.channelId);
  if (!ticket || misplaced) return interaction.reply(errorReply(misplaced ?? ticketAlreadyClosed));
  const actor = ticketActor(db, ticket, interaction);
  const refusal = ticketActionRefusal(kind, ticket, actor);
  if (refusal) return interaction.reply(errorReply(refusal));
  if (kind === 'close') return interaction.showModal(ticketCloseModal(ticket));
  await interaction.deferReply();
  const result =
    kind === 'claim'
      ? await claimTicket(db, guild, ticket, actor)
      : await unclaimTicket(db, guild, ticket, actor);
  return interaction.editReply(ticketActionReply(result));
}

/** The close form: closes the ticket with the reason given. */
export async function submitCloseForm(
  interaction: ModalSubmitInteraction,
  ticketId: number,
): Promise<unknown> {
  const guild = interaction.guild;
  if (!guild) return;
  const { db } = container;
  const ticket = getTicket(db, guild.id, ticketId);
  const misplaced = controlRefusal(ticket, interaction.channelId);
  if (!ticket || misplaced) return interaction.reply(errorReply(misplaced ?? ticketAlreadyClosed));
  const actor = ticketActor(db, ticket, interaction);
  const refusal = ticketActionRefusal('close', ticket, actor);
  if (refusal) return interaction.reply(errorReply(refusal));
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const closed = await closeTicket(
    db,
    guild,
    ticket,
    { closedBy: actor.id, reason: inputValue(interaction, ticketReasonInputId) },
    Date.now(),
  );
  // A closed channel ticket is deleted with this reply's channel; nothing left to tell.
  return interaction.editReply(ticketCloseReply(closed)).catch(() => undefined);
}
