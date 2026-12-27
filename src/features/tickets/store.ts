import { and, asc, desc, eq, gt, isNotNull, isNull, lte, ne, or, sql } from 'drizzle-orm';
import type { Db, DbOrTx } from '../../db/index.js';
import {
  guildSettings,
  type TicketMode,
  type TicketPanelStyle,
  type TicketQuestionStyle,
  ticketCategories,
  ticketPanels,
  ticketQuestions,
  ticketStaffRoles,
  tickets,
} from '../../db/schema.js';
import { ticketLimits } from './config.js';

export type TicketPanel = typeof ticketPanels.$inferSelect;
export type TicketCategory = typeof ticketCategories.$inferSelect;
export type TicketQuestion = typeof ticketQuestions.$inferSelect;
export type Ticket = typeof tickets.$inferSelect;

/** One answer of an intake form, as stored with its ticket. */
export interface TicketAnswer {
  question: string;
  answer: string;
}

// Settings

export interface TicketSettings {
  /** Where transcripts go; none means closed tickets leave no transcript. */
  transcriptChannelId?: string;
  /** How many tickets one member may have open at once. */
  maxOpen: number;
  /** Open tickets quiet for this many hours are closed; none means never. */
  autoCloseHours?: number;
}

export function ticketSettings(db: DbOrTx, guildId: string): TicketSettings {
  const row = db
    .select({
      transcriptChannelId: guildSettings.ticketTranscriptChannelId,
      maxOpen: guildSettings.ticketMaxOpen,
      autoCloseHours: guildSettings.ticketAutoCloseHours,
    })
    .from(guildSettings)
    .where(eq(guildSettings.guildId, guildId))
    .get();
  return {
    ...(row?.transcriptChannelId ? { transcriptChannelId: row.transcriptChannelId } : {}),
    maxOpen: row?.maxOpen ?? 1,
    ...(row?.autoCloseHours ? { autoCloseHours: row.autoCloseHours } : {}),
  };
}

type SettingsPatch = Partial<
  Pick<
    typeof guildSettings.$inferInsert,
    'ticketTranscriptChannelId' | 'ticketMaxOpen' | 'ticketAutoCloseHours'
  >
>;

function saveSettings(db: DbOrTx, guildId: string, patch: SettingsPatch, now: number) {
  const set = { ...patch, updatedAt: now };
  db.insert(guildSettings)
    .values({ guildId, ...set })
    .onConflictDoUpdate({ target: guildSettings.guildId, set })
    .run();
}

export function setTicketTranscripts(
  db: DbOrTx,
  guildId: string,
  channelId: string | undefined,
  now: number,
): void {
  saveSettings(db, guildId, { ticketTranscriptChannelId: channelId ?? null }, now);
}

export function setTicketMaxOpen(db: DbOrTx, guildId: string, maxOpen: number, now: number) {
  saveSettings(db, guildId, { ticketMaxOpen: maxOpen }, now);
}

export function setTicketAutoClose(
  db: DbOrTx,
  guildId: string,
  hours: number | undefined,
  now: number,
): void {
  saveSettings(db, guildId, { ticketAutoCloseHours: hours ?? null }, now);
}

/** Stops transcripts wherever this channel took them; returns those servers. */
export function clearTicketTranscriptsEverywhere(
  db: DbOrTx,
  channelId: string,
  now: number,
): string[] {
  return db
    .update(guildSettings)
    .set({ ticketTranscriptChannelId: null, updatedAt: now })
    .where(eq(guildSettings.ticketTranscriptChannelId, channelId))
    .returning({ guildId: guildSettings.guildId })
    .all()
    .map(({ guildId }) => guildId);
}

// Panels

export interface PanelInput {
  channelId: string;
  title: string;
  description: string;
  style: TicketPanelStyle;
}

export function ticketPanelList(db: DbOrTx, guildId: string): TicketPanel[] {
  return db
    .select()
    .from(ticketPanels)
    .where(eq(ticketPanels.guildId, guildId))
    .orderBy(asc(ticketPanels.id))
    .all();
}

export function getTicketPanel(
  db: DbOrTx,
  guildId: string,
  panelId: number,
): TicketPanel | undefined {
  return db
    .select()
    .from(ticketPanels)
    .where(and(eq(ticketPanels.guildId, guildId), eq(ticketPanels.id, panelId)))
    .get();
}

/** A new panel, not posted yet (no message), or `full` at the per-server limit. */
export function createTicketPanel(
  db: DbOrTx,
  guildId: string,
  createdBy: string,
  input: PanelInput,
  now: number,
): TicketPanel | 'full' {
  if (ticketPanelList(db, guildId).length >= ticketLimits.maxPanels) return 'full';
  return db
    .insert(ticketPanels)
    .values({
      guildId,
      id: sql<number>`(select coalesce(max(${ticketPanels.id}), 0) + 1 from ${ticketPanels} where ${ticketPanels.guildId} = ${guildId})`,
      ...input,
      createdBy,
      createdAt: now,
      updatedAt: now,
    })
    .returning()
    .get();
}

export function updateTicketPanel(
  db: DbOrTx,
  guildId: string,
  panelId: number,
  patch: Partial<PanelInput & { messageId: string | null }>,
  now: number,
): TicketPanel | undefined {
  return db
    .update(ticketPanels)
    .set({ ...patch, updatedAt: now })
    .where(and(eq(ticketPanels.guildId, guildId), eq(ticketPanels.id, panelId)))
    .returning()
    .get();
}

/**
 * Stores a newly posted panel's message, only while the panel is still where it was posted and
 * still shows the message `previous` (undefined: none), so a move or a newer post wins.
 */
export function setTicketPanelMessage(
  db: DbOrTx,
  guildId: string,
  panelId: number,
  where: { channelId: string; previous: string | undefined },
  messageId: string,
  now: number,
): boolean {
  return (
    db
      .update(ticketPanels)
      .set({ messageId, updatedAt: now })
      .where(
        and(
          eq(ticketPanels.guildId, guildId),
          eq(ticketPanels.id, panelId),
          eq(ticketPanels.channelId, where.channelId),
          where.previous === undefined
            ? isNull(ticketPanels.messageId)
            : eq(ticketPanels.messageId, where.previous),
        ),
      )
      .run().changes > 0
  );
}

/** Every panel, for the startup check. */
export function ticketPanelKeys(db: DbOrTx): { guildId: string; panelId: number }[] {
  return db
    .select({ guildId: ticketPanels.guildId, panelId: ticketPanels.id })
    .from(ticketPanels)
    .all();
}

export function isTicketPanelChannel(db: DbOrTx, guildId: string, channelId: string): boolean {
  return (
    db
      .select({ id: ticketPanels.id })
      .from(ticketPanels)
      .where(and(eq(ticketPanels.guildId, guildId), eq(ticketPanels.channelId, channelId)))
      .get() !== undefined
  );
}

export const ticketPanelTaken = (channelId: string, as: string) =>
  `<#${channelId}> holds a ticket panel, so it can't be ${as}.`;

/** Why a ticket panel or transcript channel can't also be `as` (another feature's), or undefined. */
export function ticketChannelTaken(
  db: DbOrTx,
  guildId: string,
  channelId: string,
  as: string,
): string | undefined {
  if (isTicketPanelChannel(db, guildId, channelId)) return ticketPanelTaken(channelId, as);
  if (ticketSettings(db, guildId).transcriptChannelId === channelId) {
    return `<#${channelId}> takes ticket transcripts, so it can't be ${as}.`;
  }
  return undefined;
}

/** Deletes a panel with its ticket types, their staff roles and questions; open tickets stay. */
function dropPanel(db: DbOrTx, guildId: string, panelId: number): TicketPanel | undefined {
  const categoryIds = db
    .select({ id: ticketCategories.id })
    .from(ticketCategories)
    .where(and(eq(ticketCategories.guildId, guildId), eq(ticketCategories.panelId, panelId)))
    .all()
    .map(({ id }) => id);
  for (const categoryId of categoryIds) dropCategoryParts(db, guildId, categoryId);
  db.delete(ticketCategories)
    .where(and(eq(ticketCategories.guildId, guildId), eq(ticketCategories.panelId, panelId)))
    .run();
  return db
    .delete(ticketPanels)
    .where(and(eq(ticketPanels.guildId, guildId), eq(ticketPanels.id, panelId)))
    .returning()
    .get();
}

export function deleteTicketPanel(
  db: Db,
  guildId: string,
  panelId: number,
): TicketPanel | undefined {
  return db.transaction((tx) => dropPanel(tx, guildId, panelId));
}

/** Deletes every panel in a deleted channel; returns them. */
export function deleteTicketPanelsIn(db: DbOrTx, channelId: string): TicketPanel[] {
  const found = db.select().from(ticketPanels).where(eq(ticketPanels.channelId, channelId)).all();
  for (const panel of found) dropPanel(db, panel.guildId, panel.id);
  return found;
}

// Ticket types (categories)

export interface CategoryInput {
  label: string;
  emoji: string | null;
  description: string | null;
  mode: TicketMode;
  parentId: string | null;
  welcome: string | null;
  pingStaff: boolean;
}

export function ticketCategoryList(db: DbOrTx, guildId: string, panelId: number): TicketCategory[] {
  return db
    .select()
    .from(ticketCategories)
    .where(and(eq(ticketCategories.guildId, guildId), eq(ticketCategories.panelId, panelId)))
    .orderBy(asc(ticketCategories.position), asc(ticketCategories.id))
    .all();
}

/** Every ticket type of the server, by panel and position. */
export function guildTicketCategories(db: DbOrTx, guildId: string): TicketCategory[] {
  return db
    .select()
    .from(ticketCategories)
    .where(eq(ticketCategories.guildId, guildId))
    .orderBy(asc(ticketCategories.panelId), asc(ticketCategories.position))
    .all();
}

export function getTicketCategory(
  db: DbOrTx,
  guildId: string,
  categoryId: number,
): TicketCategory | undefined {
  return db
    .select()
    .from(ticketCategories)
    .where(and(eq(ticketCategories.guildId, guildId), eq(ticketCategories.id, categoryId)))
    .get();
}

/**
 * A new ticket type at the end of the panel with its first staff role, or `full`. Two writes: run
 * it in a transaction.
 */
export function addTicketCategory(
  db: DbOrTx,
  guildId: string,
  panelId: number,
  input: CategoryInput,
  staffRoleId: string,
  now: number,
): TicketCategory | 'full' {
  const existing = ticketCategoryList(db, guildId, panelId);
  if (existing.length >= ticketLimits.maxCategories) return 'full';
  const position = Math.max(0, ...existing.map((category) => category.position)) + 1;
  const category = db
    .insert(ticketCategories)
    .values({
      guildId,
      // Above the types of existing tickets too: those keep the ID of a type removed since.
      id: sql<number>`(select max(
        (select coalesce(max(${ticketCategories.id}), 0) from ${ticketCategories} where ${ticketCategories.guildId} = ${guildId}),
        (select coalesce(max(${tickets.categoryId}), 0) from ${tickets} where ${tickets.guildId} = ${guildId})
      ) + 1)`,
      panelId,
      position,
      ...input,
      createdAt: now,
      updatedAt: now,
    })
    .returning()
    .get();
  db.insert(ticketStaffRoles)
    .values({ guildId, categoryId: category.id, roleId: staffRoleId })
    .run();
  return category;
}

export function updateTicketCategory(
  db: DbOrTx,
  guildId: string,
  categoryId: number,
  patch: Partial<CategoryInput>,
  now: number,
): TicketCategory | undefined {
  return db
    .update(ticketCategories)
    .set({ ...patch, updatedAt: now })
    .where(and(eq(ticketCategories.guildId, guildId), eq(ticketCategories.id, categoryId)))
    .returning()
    .get();
}

/** Ticket types whose channels opened in this deleted category now open at the top; returns them. */
export function clearTicketParentEverywhere(
  db: DbOrTx,
  parentId: string,
  now: number,
): TicketCategory[] {
  return db
    .update(ticketCategories)
    .set({ parentId: null, updatedAt: now })
    .where(eq(ticketCategories.parentId, parentId))
    .returning()
    .all();
}

function dropCategoryParts(db: DbOrTx, guildId: string, categoryId: number) {
  db.delete(ticketStaffRoles)
    .where(and(eq(ticketStaffRoles.guildId, guildId), eq(ticketStaffRoles.categoryId, categoryId)))
    .run();
  db.delete(ticketQuestions)
    .where(and(eq(ticketQuestions.guildId, guildId), eq(ticketQuestions.categoryId, categoryId)))
    .run();
}

/** Deletes a ticket type with its staff roles and questions; its open tickets stay. */
export function removeTicketCategory(
  db: Db,
  guildId: string,
  categoryId: number,
): TicketCategory | undefined {
  return db.transaction((tx) => {
    dropCategoryParts(tx, guildId, categoryId);
    return tx
      .delete(ticketCategories)
      .where(and(eq(ticketCategories.guildId, guildId), eq(ticketCategories.id, categoryId)))
      .returning()
      .get();
  });
}

// Staff roles

export function ticketStaffRoleIds(db: DbOrTx, guildId: string, categoryId: number): string[] {
  return db
    .select({ roleId: ticketStaffRoles.roleId })
    .from(ticketStaffRoles)
    .where(and(eq(ticketStaffRoles.guildId, guildId), eq(ticketStaffRoles.categoryId, categoryId)))
    .orderBy(asc(ticketStaffRoles.roleId))
    .all()
    .map(({ roleId }) => roleId);
}

/** Whether a role is staff of any of the server's ticket types. */
export function isTicketStaffRole(db: DbOrTx, guildId: string, roleId: string): boolean {
  return (
    db
      .select({ roleId: ticketStaffRoles.roleId })
      .from(ticketStaffRoles)
      .where(and(eq(ticketStaffRoles.guildId, guildId), eq(ticketStaffRoles.roleId, roleId)))
      .get() !== undefined
  );
}

export function addTicketStaffRole(
  db: DbOrTx,
  guildId: string,
  categoryId: number,
  roleId: string,
): 'added' | 'exists' | 'full' {
  const current = ticketStaffRoleIds(db, guildId, categoryId);
  if (current.includes(roleId)) return 'exists';
  if (current.length >= ticketLimits.maxStaffRoles) return 'full';
  db.insert(ticketStaffRoles).values({ guildId, categoryId, roleId }).run();
  return 'added';
}

export function removeTicketStaffRole(
  db: DbOrTx,
  guildId: string,
  categoryId: number,
  roleId: string,
): boolean {
  return (
    db
      .delete(ticketStaffRoles)
      .where(
        and(
          eq(ticketStaffRoles.guildId, guildId),
          eq(ticketStaffRoles.categoryId, categoryId),
          eq(ticketStaffRoles.roleId, roleId),
        ),
      )
      .run().changes > 0
  );
}

/** Takes a deleted role off every ticket type; returns the types it staffed. */
export function removeTicketStaffRoleEverywhere(
  db: DbOrTx,
  guildId: string,
  roleId: string,
): number[] {
  return db
    .delete(ticketStaffRoles)
    .where(and(eq(ticketStaffRoles.guildId, guildId), eq(ticketStaffRoles.roleId, roleId)))
    .returning({ categoryId: ticketStaffRoles.categoryId })
    .all()
    .map(({ categoryId }) => categoryId);
}

// Questions

export interface QuestionInput {
  label: string;
  placeholder: string | null;
  style: TicketQuestionStyle;
  required: boolean;
}

export function ticketQuestionList(
  db: DbOrTx,
  guildId: string,
  categoryId: number,
): TicketQuestion[] {
  return db
    .select()
    .from(ticketQuestions)
    .where(and(eq(ticketQuestions.guildId, guildId), eq(ticketQuestions.categoryId, categoryId)))
    .orderBy(asc(ticketQuestions.position))
    .all();
}

export function addTicketQuestion(
  db: DbOrTx,
  guildId: string,
  categoryId: number,
  input: QuestionInput,
): TicketQuestion | 'full' {
  const current = ticketQuestionList(db, guildId, categoryId);
  if (current.length >= ticketLimits.maxQuestions) return 'full';
  return db
    .insert(ticketQuestions)
    .values({ guildId, categoryId, position: current.length + 1, ...input })
    .returning()
    .get();
}

/** Removes question `position` (from 1) and moves the later ones up; returns it, if it existed. */
export function removeTicketQuestion(
  db: Db,
  guildId: string,
  categoryId: number,
  position: number,
): TicketQuestion | undefined {
  return db.transaction((tx) => {
    const current = ticketQuestionList(tx, guildId, categoryId);
    const removed = current.find((question) => question.position === position);
    if (!removed) return undefined;
    tx.delete(ticketQuestions)
      .where(and(eq(ticketQuestions.guildId, guildId), eq(ticketQuestions.categoryId, categoryId)))
      .run();
    const rest = current.filter((question) => question !== removed);
    if (rest.length > 0) {
      tx.insert(ticketQuestions)
        .values(rest.map((question, index) => ({ ...question, position: index + 1 })))
        .run();
    }
    return removed;
  });
}

// Tickets

export interface TicketOpening {
  guildId: string;
  categoryId: number;
  openerId: string;
  mode: TicketMode;
  /** The opening interaction's ID: a retried open finds the same ticket. */
  creationId: string;
  answers: TicketAnswer[];
}

export type TicketReservation =
  { ticket: Ticket; created: boolean } | { full: Ticket[] } | { waitUntil: number };

const byGuildAndId = (guildId: string, id: number) =>
  and(eq(tickets.guildId, guildId), eq(tickets.id, id));

/**
 * The member's open tickets, and opens still in progress (not abandoned by a crash). A `closing`
 * ticket doesn't count: its close is decided, and finishing it is the bot's job.
 */
export function activeTicketsOf(
  db: DbOrTx,
  guildId: string,
  openerId: string,
  now: number,
): Ticket[] {
  return db
    .select()
    .from(tickets)
    .where(
      and(
        eq(tickets.guildId, guildId),
        eq(tickets.openerId, openerId),
        or(
          eq(tickets.status, 'open'),
          and(
            eq(tickets.status, 'opening'),
            gt(tickets.createdAt, now - ticketLimits.openingStaleMs),
          ),
        ),
      ),
    )
    .orderBy(asc(tickets.id))
    .all();
}

/**
 * When the member may open their next ticket here, or undefined when they may now: `openCooldownMs`
 * after their newest ticket, whatever its status. A failed open released its row.
 */
export function openCooldownEnd(
  db: DbOrTx,
  guildId: string,
  openerId: string,
  now: number,
): number | undefined {
  const newest = db
    .select({ at: sql<number | null>`max(${tickets.createdAt})` })
    .from(tickets)
    .where(and(eq(tickets.guildId, guildId), eq(tickets.openerId, openerId)))
    .get()?.at;
  if (newest == null) return undefined;
  const end = newest + ticketLimits.openCooldownMs;
  return end > now ? end : undefined;
}

/**
 * Claims a ticket number before its thread or channel exists: the row with this creation ID if
 * there is one (a retried open), `full` with the member's active tickets at `maxOpen`,
 * `waitUntil` inside their opening cooldown, or a new `opening` row. One transaction, so two quick
 * presses can't both pass.
 */
export function reserveTicket(
  db: Db,
  opening: TicketOpening,
  maxOpen: number,
  now: number,
): TicketReservation {
  return db.transaction((tx) => {
    const existing = tx
      .select()
      .from(tickets)
      .where(eq(tickets.creationId, opening.creationId))
      .get();
    if (existing) return { ticket: existing, created: false };
    const active = activeTicketsOf(tx, opening.guildId, opening.openerId, now);
    if (active.length >= maxOpen) return { full: active };
    const waitUntil = openCooldownEnd(tx, opening.guildId, opening.openerId, now);
    if (waitUntil !== undefined) return { waitUntil };
    const ticket = tx
      .insert(tickets)
      .values({
        ...opening,
        id: sql<number>`(select coalesce(max(${tickets.id}), 0) + 1 from ${tickets} where ${tickets.guildId} = ${opening.guildId})`,
        answers: JSON.stringify(opening.answers),
        status: 'opening',
        createdAt: now,
        lastActivityAt: now,
      })
      .returning()
      .get();
    return { ticket, created: true };
  });
}

/** Records the thread or channel of a ticket being opened. */
export function setTicketChannel(db: DbOrTx, guildId: string, id: number, channelId: string) {
  db.update(tickets)
    .set({ channelId })
    .where(and(byGuildAndId(guildId, id), eq(tickets.status, 'opening')))
    .run();
}

/** Records the first message of a ticket being opened, so a restart from here on completes it. */
export function setTicketHeader(db: DbOrTx, guildId: string, id: number, headerMessageId: string) {
  db.update(tickets)
    .set({ headerMessageId })
    .where(and(byGuildAndId(guildId, id), eq(tickets.status, 'opening')))
    .run();
}

/** `opening` to `open` with its first message; false if the open was abandoned meanwhile. */
export function markTicketOpen(
  db: DbOrTx,
  guildId: string,
  id: number,
  headerMessageId: string,
  now: number,
): boolean {
  return (
    db
      .update(tickets)
      .set({ status: 'open', headerMessageId, lastActivityAt: now })
      .where(and(byGuildAndId(guildId, id), eq(tickets.status, 'opening')))
      .run().changes > 0
  );
}

/** Gives back the number of an open that failed. */
export function releaseTicket(db: DbOrTx, guildId: string, id: number): boolean {
  return (
    db
      .delete(tickets)
      .where(and(byGuildAndId(guildId, id), eq(tickets.status, 'opening')))
      .run().changes > 0
  );
}

/**
 * Marks an open that failed but whose thread or channel is still there: it keeps its number, since
 * that place may hold its controls, and counts against neither the limit nor the cooldown. With no
 * first message recorded, the next {@link unfinishedOpens} run deletes the place.
 */
export function abandonOpen(db: DbOrTx, guildId: string, id: number, channelId: string): void {
  db.update(tickets)
    .set({ channelId, headerMessageId: null, createdAt: 0 })
    .where(and(byGuildAndId(guildId, id), eq(tickets.status, 'opening')))
    .run();
}

/** Every open still `opening` that was reserved up to `before`; without it, all of them. */
export function unfinishedOpens(db: DbOrTx, before?: number): Ticket[] {
  return db
    .select()
    .from(tickets)
    .where(
      and(
        eq(tickets.status, 'opening'),
        before === undefined ? undefined : lte(tickets.createdAt, before),
      ),
    )
    .all();
}

export function getTicket(db: DbOrTx, guildId: string, id: number): Ticket | undefined {
  return db.select().from(tickets).where(byGuildAndId(guildId, id)).get();
}

/** The ticket a thread or channel belongs to, whatever its status. */
export function ticketInChannel(db: DbOrTx, channelId: string): Ticket | undefined {
  return db
    .select()
    .from(tickets)
    .where(eq(tickets.channelId, channelId))
    .orderBy(desc(tickets.createdAt))
    .get();
}

export function openTicketsOf(db: DbOrTx, guildId: string, openerId: string): Ticket[] {
  return db
    .select()
    .from(tickets)
    .where(
      and(eq(tickets.guildId, guildId), eq(tickets.openerId, openerId), eq(tickets.status, 'open')),
    )
    .orderBy(asc(tickets.id))
    .all();
}

export function countOpenTickets(db: DbOrTx, guildId: string): number {
  return (
    db
      .select({ count: sql<number>`count(*)` })
      .from(tickets)
      .where(and(eq(tickets.guildId, guildId), eq(tickets.status, 'open')))
      .get()?.count ?? 0
  );
}

/** Every open ticket's thread or channel, for the activity tracker. */
export function openTicketChannels(
  db: DbOrTx,
): { guildId: string; id: number; channelId: string }[] {
  return db
    .select({ guildId: tickets.guildId, id: tickets.id, channelId: tickets.channelId })
    .from(tickets)
    .where(and(eq(tickets.status, 'open'), isNotNull(tickets.channelId)))
    .all()
    .flatMap(({ channelId, ...rest }) => (channelId ? [{ ...rest, channelId }] : []));
}

/**
 * `open` to `closing`, with who closed it and why; the row, or undefined when it was not open (the
 * first close wins), or was active after `quietSince` when that is given.
 */
export function beginTicketClose(
  db: DbOrTx,
  guildId: string,
  id: number,
  close: { closedBy: string | null; reason: string | null; quietSince?: number | undefined },
  now: number,
): Ticket | undefined {
  return db
    .update(tickets)
    .set({ status: 'closing', closedAt: now, closedBy: close.closedBy, closeReason: close.reason })
    .where(
      and(
        byGuildAndId(guildId, id),
        eq(tickets.status, 'open'),
        close.quietSince === undefined ? undefined : lte(tickets.lastActivityAt, close.quietSince),
      ),
    )
    .returning()
    .get();
}

/** `closing` to `closed`, once nothing is left to do with its thread or channel. */
export function finishTicketCloseRow(db: DbOrTx, guildId: string, id: number): void {
  db.update(tickets)
    .set({ status: 'closed' })
    .where(and(byGuildAndId(guildId, id), eq(tickets.status, 'closing')))
    .run();
}

/** Every close still to be finished, longest waiting first. */
export function closingTickets(db: DbOrTx): Pick<Ticket, 'guildId' | 'id'>[] {
  return db
    .select({ guildId: tickets.guildId, id: tickets.id })
    .from(tickets)
    .where(eq(tickets.status, 'closing'))
    .orderBy(asc(tickets.closedAt))
    .all();
}

/** Closes the open tickets of a deleted thread or channel, with no transcript; returns them. */
export function closeTicketsInChannel(
  db: DbOrTx,
  channelId: string,
  reason: string,
  now: number,
): Ticket[] {
  return db
    .update(tickets)
    .set({ status: 'closed', closedAt: now, closedBy: null, closeReason: reason })
    .where(and(eq(tickets.channelId, channelId), eq(tickets.status, 'open')))
    .returning()
    .all();
}

/** The server's open thread tickets, whatever their panel or ticket type became. */
export function openThreadTickets(db: DbOrTx, guildId: string): Ticket[] {
  return db
    .select()
    .from(tickets)
    .where(
      and(
        eq(tickets.guildId, guildId),
        eq(tickets.mode, 'thread'),
        eq(tickets.status, 'open'),
        isNotNull(tickets.channelId),
      ),
    )
    .all();
}

/** Claims an unclaimed open ticket; the claimed row, or undefined when it can't be. */
export function claimTicketRow(
  db: DbOrTx,
  guildId: string,
  id: number,
  userId: string,
): Ticket | undefined {
  return db
    .update(tickets)
    .set({ claimedBy: userId })
    .where(and(byGuildAndId(guildId, id), eq(tickets.status, 'open'), isNull(tickets.claimedBy)))
    .returning()
    .get();
}

/** Drops `claimedBy`'s claim on an open ticket; the row, or undefined when it changed. */
export function unclaimTicketRow(
  db: DbOrTx,
  guildId: string,
  id: number,
  claimedBy: string,
): Ticket | undefined {
  return db
    .update(tickets)
    .set({ claimedBy: null })
    .where(
      and(byGuildAndId(guildId, id), eq(tickets.status, 'open'), eq(tickets.claimedBy, claimedBy)),
    )
    .returning()
    .get();
}

export function touchTicket(db: DbOrTx, guildId: string, id: number, now: number): void {
  db.update(tickets)
    .set({ lastActivityAt: now })
    .where(and(byGuildAndId(guildId, id), eq(tickets.status, 'open')))
    .run();
}

/** Open tickets quiet for longer than their server's auto-close time, oldest first. */
export function idleTickets(db: DbOrTx, now: number, limit: number): Ticket[] {
  return db
    .select({ ticket: tickets })
    .from(tickets)
    .innerJoin(guildSettings, eq(guildSettings.guildId, tickets.guildId))
    .where(
      and(
        eq(tickets.status, 'open'),
        isNotNull(guildSettings.ticketAutoCloseHours),
        sql`${tickets.lastActivityAt} <= ${now} - ${guildSettings.ticketAutoCloseHours} * 3600000`,
      ),
    )
    .orderBy(asc(tickets.lastActivityAt))
    .limit(limit)
    .all()
    .map(({ ticket }) => ticket);
}

/** Removes the form answers of tickets that closed `answersKeptMs` ago or longer. */
export function clearOldTicketAnswers(db: DbOrTx, now: number): number {
  return db
    .update(tickets)
    .set({ answers: '[]' })
    .where(
      and(
        eq(tickets.status, 'closed'),
        lte(tickets.closedAt, now - ticketLimits.answersKeptMs),
        ne(tickets.answers, '[]'),
      ),
    )
    .run().changes;
}

/** A stored ticket's form answers; malformed JSON reads as none. */
export function ticketAnswers(ticket: Pick<Ticket, 'answers'>): TicketAnswer[] {
  try {
    const parsed: unknown = JSON.parse(ticket.answers);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (entry): entry is TicketAnswer =>
        typeof entry?.question === 'string' && typeof entry?.answer === 'string',
    );
  } catch {
    return [];
  }
}
