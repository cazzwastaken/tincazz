import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { Db } from '../src/db/index.js';
import { ticketLimits } from '../src/features/tickets/config.js';
import {
  abandonOpen,
  activeTicketsOf,
  addTicketCategory,
  addTicketQuestion,
  addTicketStaffRole,
  beginTicketClose,
  type CategoryInput,
  claimTicketRow,
  clearOldTicketAnswers,
  closeTicketsInChannel,
  createTicketPanel,
  deleteTicketPanel,
  deleteTicketPanelsIn,
  finishTicketCloseRow,
  getTicket,
  getTicketCategory,
  markTicketOpen,
  openCooldownEnd,
  openThreadTickets,
  releaseTicket,
  removeTicketCategory,
  removeTicketQuestion,
  removeTicketStaffRole,
  removeTicketStaffRoleEverywhere,
  reserveTicket,
  setTicketAutoClose,
  setTicketChannel,
  setTicketMaxOpen,
  setTicketTranscripts,
  type Ticket,
  type TicketOpening,
  ticketAnswers,
  ticketCategoryList,
  ticketPanelList,
  ticketQuestionList,
  ticketSettings,
  ticketStaffRoleIds,
  touchTicket,
  unclaimTicketRow,
  unfinishedOpens,
} from '../src/features/tickets/store.js';
import { testDatabase } from './support/db.js';

const guildA = '200000000000000001';
const guildB = '200000000000000002';

const category: CategoryInput = {
  label: 'Help',
  emoji: null,
  description: null,
  mode: 'thread',
  parentId: null,
  welcome: null,
  pingStaff: false,
};

function panel(db: Db, guildId = guildA, channelId = '300000000000000001') {
  const created = createTicketPanel(
    db,
    guildId,
    'admin',
    { channelId, title: 'Support', description: '', style: 'buttons' },
    1,
  );
  if (created === 'full') throw new Error('full');
  return created;
}

function type(db: Db, panelId: number, guildId = guildA, label = 'Help') {
  const created = addTicketCategory(db, guildId, panelId, { ...category, label }, 'staff', 1);
  if (created === 'full') throw new Error('full');
  return created;
}

let presses = 0;
const opening = (overrides: Partial<TicketOpening> = {}): TicketOpening => ({
  guildId: guildA,
  categoryId: 1,
  openerId: 'opener',
  mode: 'thread',
  creationId: `interaction-${++presses}`,
  answers: [],
  ...overrides,
});

/** Reserves a ticket and marks it open, as a successful open does. */
function openOne(db: Db, overrides: Partial<TicketOpening> = {}, maxOpen = 10, now = 1_000) {
  const ticket = reserved(db, overrides, maxOpen, now);
  setTicketChannel(db, ticket.guildId, ticket.id, `thread-${ticket.guildId}-${ticket.id}`);
  expect(markTicketOpen(db, ticket.guildId, ticket.id, `header-${ticket.id}`, now)).toBe(true);
  return getTicket(db, ticket.guildId, ticket.id) as Ticket;
}

/** A reservation that must succeed. */
function reserved(db: Db, overrides: Partial<TicketOpening> = {}, maxOpen = 10, now = 1_000) {
  const result = reserveTicket(db, opening(overrides), maxOpen, now);
  if (!('ticket' in result)) throw new Error('refused');
  return result.ticket;
}

const { openCooldownMs, answersKeptMs } = ticketLimits;

/** A whole close as the store sees it: decided, then finished. */
function closeRow(
  db: Db,
  guildId: string,
  id: number,
  close: { closedBy: string | null; reason: string | null },
  now: number,
) {
  if (!beginTicketClose(db, guildId, id, close, now)) return undefined;
  finishTicketCloseRow(db, guildId, id);
  return getTicket(db, guildId, id);
}

describe('ticket numbering', () => {
  it('numbers panels, ticket types and tickets per server', () => {
    const db = testDatabase();
    const first = panel(db);
    const second = panel(db, guildA, '300000000000000002');
    const other = panel(db, guildB);
    expect([first.id, second.id, other.id]).toEqual([1, 2, 1]);

    // Ticket types count across the server's panels, positions within each panel.
    const a1 = type(db, first.id);
    const a2 = type(db, second.id);
    const a3 = type(db, first.id, guildA, 'Report');
    const b1 = type(db, other.id, guildB);
    expect([a1.id, a2.id, a3.id, b1.id]).toEqual([1, 2, 3, 1]);
    expect([a1.position, a2.position, a3.position]).toEqual([1, 1, 2]);

    const t1 = openOne(db, { categoryId: a1.id });
    const t2 = openOne(db, { categoryId: a2.id, openerId: 'someone else' });
    const u1 = openOne(db, { guildId: guildB, categoryId: b1.id });
    expect([t1.id, t2.id, u1.id]).toEqual([1, 2, 1]);
  });

  it('never gives a new ticket type the ID a ticket still has', () => {
    const db = testDatabase();
    const { id: panelId } = panel(db);
    type(db, panelId);
    const removed = type(db, panelId);
    openOne(db, { categoryId: removed.id });
    removeTicketCategory(db, guildA, removed.id);
    expect(type(db, panelId).id).toBe(removed.id + 1);
    // Another server's tickets don't matter.
    expect(type(db, panel(db, guildB).id, guildB).id).toBe(1);
  });

  it('keeps the number of a failed open whose place is still there, holding nobody back', () => {
    const db = testDatabase();
    const failed = reserved(db, {}, 1, 1_000_000);
    abandonOpen(db, guildA, failed.id, 'thread-1');
    expect(unfinishedOpens(db, 0)).toMatchObject([{ id: failed.id, channelId: 'thread-1' }]);
    expect(reserved(db, {}, 1, 1_000_001).id).toBe(failed.id + 1);
  });

  it('gives back the number of an open that failed', () => {
    const db = testDatabase();
    const { id } = reserved(db, {}, 1, 1);
    expect(releaseTicket(db, guildA, id)).toBe(true);
    expect(getTicket(db, guildA, id)).toBeUndefined();
    // A failed open starts no cooldown either.
    const again = reserveTicket(db, opening(), 1, 2);
    expect('ticket' in again && again.ticket.id).toBe(1);
    // An open ticket is never released.
    const open = openOne(db, { openerId: 'other' });
    expect(releaseTicket(db, guildA, open.id)).toBe(false);
    expect(getTicket(db, guildA, open.id)?.status).toBe('open');
  });
});

describe('ticket reservation', () => {
  it('finds the same ticket for a retried open, even at the limit', () => {
    const db = testDatabase();
    const first = reserveTicket(db, opening({ creationId: 'press-1' }), 1, 1);
    const retry = reserveTicket(db, opening({ creationId: 'press-1' }), 1, 2);
    expect(first).toMatchObject({ created: true, ticket: { id: 1, status: 'opening' } });
    expect(retry).toMatchObject({ created: false, ticket: { id: 1 } });
    expect(activeTicketsOf(db, guildA, 'opener', 3)).toHaveLength(1);
  });

  it('holds each member to their open ticket limit', () => {
    const db = testDatabase();
    const first = openOne(db, {}, 1);
    const refused = reserveTicket(db, opening(), 1, 2_000);
    expect(refused).toEqual({ full: [first] });
    // Other members and other servers have their own counts.
    expect(reserveTicket(db, opening({ openerId: 'someone else' }), 1, 2_000)).toMatchObject({
      created: true,
    });
    expect(reserveTicket(db, opening({ guildId: guildB }), 1, 2_000)).toMatchObject({
      created: true,
    });
    // A higher limit lets them open another; closing one frees a place.
    const later = 1_000 + openCooldownMs;
    expect(reserveTicket(db, opening(), 2, later)).toMatchObject({ created: true });
    expect('full' in reserveTicket(db, opening(), 2, later)).toBe(true);
    closeRow(db, guildA, first.id, { closedBy: 'opener', reason: null }, later);
    expect(reserveTicket(db, opening(), 2, later + openCooldownMs)).toMatchObject({
      created: true,
    });
  });

  it('lets a member open one ticket per server each cooldown, closed ones counted', () => {
    const db = testDatabase();
    const first = openOne(db, { creationId: 'press-1' });
    closeRow(db, guildA, first.id, { closedBy: 'opener', reason: null }, 2_000);
    const end = 1_000 + openCooldownMs;
    expect(reserveTicket(db, opening(), 1, end - 1)).toEqual({ waitUntil: end });
    expect(openCooldownEnd(db, guildA, 'opener', end - 1)).toBe(end);
    expect(openCooldownEnd(db, guildA, 'opener', end)).toBeUndefined();
    // A retried interaction still finds its ticket.
    expect(reserveTicket(db, opening({ creationId: 'press-1' }), 1, 2_000)).toMatchObject({
      created: false,
      ticket: { id: first.id },
    });
    // Other members and other servers are not held back.
    reserved(db, { openerId: 'someone else' }, 1, 2_000);
    reserved(db, { guildId: guildB }, 1, 2_000);
    const second = reserved(db, {}, 1, end);
    // At the limit and inside the cooldown, the limit is what the member hears.
    expect(reserveTicket(db, opening(), 1, end + 1)).toMatchObject({ full: [{ id: second.id }] });
  });

  it('counts an open in progress, until it is stale', () => {
    const db = testDatabase();
    reserveTicket(db, opening(), 1, 1_000);
    // Stale opens are far older than the cooldown.
    expect('full' in reserveTicket(db, opening(), 1, 1_000 + ticketLimits.openingStaleMs - 1)).toBe(
      true,
    );
    expect(reserveTicket(db, opening(), 1, 1_000 + ticketLimits.openingStaleMs + 1)).toMatchObject({
      created: true,
    });
  });

  it('keeps the limit and one ticket per creation ID over any run of opens and closes', async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 3 }),
        fc.array(
          fc.record({
            op: fc.constantFrom('reserve', 'open', 'release', 'close'),
            user: fc.constantFrom('u1', 'u2'),
            press: fc.integer({ min: 1, max: 6 }),
          }),
          { maxLength: 30 },
        ),
        (maxOpen, ops) => {
          const db = testDatabase();
          const byPress = new Map<number, number>();
          let clock = 1;
          const rowOf = db.$client.prepare('select id from tickets where creation_id = ?');
          for (const { op, user, press } of ops) {
            const id = byPress.get(press);
            if (op === 'reserve') {
              const existing = rowOf.get(`press-${press}`) as { id: number } | undefined;
              // Spaced past the cooldown, so the limit is what gets exercised.
              clock += openCooldownMs;
              const reserved = reserveTicket(
                db,
                opening({ openerId: user, creationId: `press-${press}` }),
                maxOpen,
                clock,
              );
              if (existing) {
                expect(reserved).toMatchObject({ created: false, ticket: { id: existing.id } });
              }
              if ('ticket' in reserved) byPress.set(press, reserved.ticket.id);
            } else if (id !== undefined && op === 'open') {
              markTicketOpen(db, guildA, id, 'header', 1);
            } else if (id !== undefined && op === 'release') {
              releaseTicket(db, guildA, id);
            } else if (id !== undefined) {
              closeRow(db, guildA, id, { closedBy: null, reason: null }, 1);
            }
            for (const member of ['u1', 'u2']) {
              expect(activeTicketsOf(db, guildA, member, 1).length).toBeLessThanOrEqual(maxOpen);
            }
          }
          const rows = db.$client.prepare('select id from tickets').all() as { id: number }[];
          expect(new Set(rows.map((row) => row.id)).size).toBe(rows.length);
        },
      ),
      { numRuns: 60 },
    );
  });
});

describe('ticket state changes', () => {
  it('lets the first close win and keeps its closer and reason', () => {
    const db = testDatabase();
    const ticket = openOne(db);
    const first = closeRow(db, guildA, ticket.id, { closedBy: 'staff', reason: 'Done' }, 5);
    const second = closeRow(db, guildA, ticket.id, { closedBy: 'other', reason: 'Late' }, 6);
    expect(first).toMatchObject({ status: 'closed', closedBy: 'staff', closeReason: 'Done' });
    expect(second).toBeUndefined();
    expect(getTicket(db, guildA, ticket.id)).toMatchObject({
      closedBy: 'staff',
      closeReason: 'Done',
      closedAt: 5,
    });
    // An open still in progress can't be closed.
    const opened = reserved(db, { openerId: 'other' }, 1, 1);
    expect(closeRow(db, guildA, opened.id, { closedBy: null, reason: null }, 7)).toBe(undefined);
  });

  it('begins an auto-close only while the ticket has been quiet long enough', () => {
    const db = testDatabase();
    const ticket = openOne(db);
    const quietSince = 5_000;
    const close = { closedBy: null, reason: 'Quiet', quietSince };
    touchTicket(db, guildA, ticket.id, quietSince + 1);
    expect(beginTicketClose(db, guildA, ticket.id, close, 9_000)).toBeUndefined();
    expect(getTicket(db, guildA, ticket.id)?.status).toBe('open');
    touchTicket(db, guildA, ticket.id, quietSince);
    expect(beginTicketClose(db, guildA, ticket.id, close, 9_000)?.status).toBe('closing');
  });

  it('closes only the open tickets of a deleted thread or channel', () => {
    const db = testDatabase();
    const ticket = openOne(db);
    const closed = closeTicketsInChannel(db, ticket.channelId as string, 'Gone', 9);
    expect(closed).toMatchObject([{ id: ticket.id, closeReason: 'Gone', closedBy: null }]);
    expect(closeTicketsInChannel(db, ticket.channelId as string, 'Again', 10)).toEqual([]);
  });

  it('claims an unclaimed open ticket once, and unclaims only for its claimer', () => {
    const db = testDatabase();
    const ticket = openOne(db);
    expect(claimTicketRow(db, guildA, ticket.id, 'staff-1')).toMatchObject({
      claimedBy: 'staff-1',
    });
    expect(claimTicketRow(db, guildA, ticket.id, 'staff-2')).toBeUndefined();
    expect(unclaimTicketRow(db, guildA, ticket.id, 'staff-2')).toBeUndefined();
    expect(unclaimTicketRow(db, guildA, ticket.id, 'staff-1')).toMatchObject({ claimedBy: null });
    expect(claimTicketRow(db, guildA, ticket.id, 'staff-2')).toMatchObject({
      claimedBy: 'staff-2',
    });
    closeRow(db, guildA, ticket.id, { closedBy: null, reason: null }, 1);
    expect(unclaimTicketRow(db, guildA, ticket.id, 'staff-2')).toBeUndefined();
    const other = openOne(db, { openerId: 'other' });
    closeRow(db, guildA, other.id, { closedBy: null, reason: null }, 1);
    expect(claimTicketRow(db, guildA, other.id, 'staff-1')).toBeUndefined();
  });

  it('removes the answers of long closed tickets only', () => {
    const db = testDatabase();
    const answers = [{ question: 'Q', answer: 'A' }];
    const closedAt = 10_000;
    const make = (openerId: string) => openOne(db, { openerId, answers }).id;
    const old = make('old');
    closeRow(db, guildA, old, { closedBy: null, reason: null }, closedAt);
    const recent = make('recent');
    closeRow(db, guildA, recent, { closedBy: null, reason: null }, closedAt + 1);
    const closing = make('closing');
    beginTicketClose(db, guildA, closing, { closedBy: null, reason: null }, closedAt);
    const open = make('open');
    const unfinished = reserved(db, { openerId: 'opening', answers }).id;

    const stored = (id: number) => getTicket(db, guildA, id)?.answers;
    expect(clearOldTicketAnswers(db, closedAt + answersKeptMs - 1)).toBe(0);
    expect(clearOldTicketAnswers(db, closedAt + answersKeptMs)).toBe(1);
    expect(stored(old)).toBe('[]');
    for (const id of [recent, closing, open, unfinished]) {
      expect(stored(id)).toBe(JSON.stringify(answers));
    }
    // Nothing is rewritten once cleared.
    expect(clearOldTicketAnswers(db, closedAt + answersKeptMs)).toBe(0);
  });

  it('reads malformed stored answers as none', () => {
    expect(ticketAnswers({ answers: 'not json' })).toEqual([]);
    expect(ticketAnswers({ answers: '{"question":"a"}' })).toEqual([]);
    expect(ticketAnswers({ answers: '[{"question":"Q","answer":"A"},{"x":1}]' })).toEqual([
      { question: 'Q', answer: 'A' },
    ]);
  });
});

describe('ticket type parts', () => {
  it('asks at most five questions, in order, and moves later ones up on removal', () => {
    const db = testDatabase();
    const help = type(db, panel(db).id);
    for (const label of ['q1', 'q2', 'q3', 'q4', 'q5']) {
      expect(
        addTicketQuestion(db, guildA, help.id, {
          label,
          placeholder: null,
          style: 'short',
          required: true,
        }),
      ).toMatchObject({ label });
    }
    expect(
      addTicketQuestion(db, guildA, help.id, {
        label: 'q6',
        placeholder: null,
        style: 'short',
        required: true,
      }),
    ).toBe('full');
    expect(removeTicketQuestion(db, guildA, help.id, 2)).toMatchObject({ label: 'q2' });
    expect(removeTicketQuestion(db, guildA, help.id, 9)).toBeUndefined();
    const list = ticketQuestionList(db, guildA, help.id);
    expect(list.map(({ label, position }) => [label, position])).toEqual([
      ['q1', 1],
      ['q3', 2],
      ['q4', 3],
      ['q5', 4],
    ]);
    expect(
      addTicketQuestion(db, guildA, help.id, {
        label: 'q6',
        placeholder: null,
        style: 'paragraph',
        required: false,
      }),
    ).toMatchObject({ position: 5 });
  });

  it('keeps at most five distinct staff roles per ticket type', () => {
    const db = testDatabase();
    const help = type(db, panel(db).id);
    expect(addTicketStaffRole(db, guildA, help.id, 'staff')).toBe('exists');
    for (const role of ['r2', 'r3', 'r4', 'r5']) {
      expect(addTicketStaffRole(db, guildA, help.id, role)).toBe('added');
    }
    expect(addTicketStaffRole(db, guildA, help.id, 'r6')).toBe('full');
    expect(removeTicketStaffRole(db, guildA, help.id, 'r3')).toBe(true);
    expect(removeTicketStaffRole(db, guildA, help.id, 'r3')).toBe(false);
    expect(ticketStaffRoleIds(db, guildA, help.id).sort()).toEqual(['r2', 'r4', 'r5', 'staff']);
  });

  it('takes a deleted role off every ticket type of its server only', () => {
    const db = testDatabase();
    const first = type(db, panel(db).id);
    const second = type(db, first.panelId, guildA, 'Report');
    const elsewhere = type(db, panel(db, guildB).id, guildB);
    expect(removeTicketStaffRoleEverywhere(db, guildA, 'staff').sort()).toEqual([
      first.id,
      second.id,
    ]);
    expect(ticketStaffRoleIds(db, guildB, elsewhere.id)).toEqual(['staff']);
  });

  it('deletes a panel with its ticket types, staff roles and questions, and keeps tickets', () => {
    const db = testDatabase();
    const doomed = panel(db);
    const kept = panel(db, guildA, '300000000000000002');
    const gone = type(db, doomed.id);
    addTicketQuestion(db, guildA, gone.id, {
      label: 'Why?',
      placeholder: null,
      style: 'short',
      required: true,
    });
    const stays = type(db, kept.id, guildA, 'Stays');
    const ticket = openOne(db, { categoryId: gone.id });

    expect(deleteTicketPanel(db, guildA, doomed.id)).toMatchObject({ id: doomed.id });
    expect(ticketPanelList(db, guildA).map(({ id }) => id)).toEqual([kept.id]);
    expect(getTicketCategory(db, guildA, gone.id)).toBeUndefined();
    expect(ticketStaffRoleIds(db, guildA, gone.id)).toEqual([]);
    expect(ticketQuestionList(db, guildA, gone.id)).toEqual([]);
    expect(ticketCategoryList(db, guildA, kept.id).map(({ id }) => id)).toEqual([stays.id]);
    expect(getTicket(db, guildA, ticket.id)?.status).toBe('open');
    expect(deleteTicketPanel(db, guildA, doomed.id)).toBeUndefined();

    // Removing a ticket type alone keeps its tickets too.
    const later = openOne(db, { categoryId: stays.id, openerId: 'other' });
    expect(removeTicketCategory(db, guildA, stays.id)).toMatchObject({ id: stays.id });
    expect(getTicket(db, guildA, later.id)?.status).toBe('open');
  });

  it("finds a server's open thread tickets, and a deleted channel's panels in every server", () => {
    const db = testDatabase();
    const channelId = '300000000000000009';
    const here = type(db, panel(db, guildA, channelId).id);
    const there = type(db, panel(db, guildB, channelId).id, guildB);
    const elsewhere = type(db, panel(db, guildA, '300000000000000002').id);
    const thread = openOne(db, { categoryId: here.id });
    const otherPanel = openOne(db, { categoryId: elsewhere.id, openerId: 'other panel' });
    // Its ticket type is gone, but its thread may still be.
    const orphan = openOne(db, { categoryId: 99, openerId: 'orphan' });
    openOne(db, { guildId: guildB, categoryId: there.id });
    openOne(db, { categoryId: here.id, openerId: 'channel ticket', mode: 'channel' });
    const closed = openOne(db, { categoryId: here.id, openerId: 'closed one' });
    closeRow(db, guildA, closed.id, { closedBy: null, reason: null }, 1);
    // Still opening: it has no thread yet.
    reserveTicket(db, opening({ openerId: 'opening' }), 10, 1_000);

    expect(
      openThreadTickets(db, guildA)
        .map(({ id }) => id)
        .sort((a, b) => a - b),
    ).toEqual([thread.id, otherPanel.id, orphan.id]);
    expect(
      deleteTicketPanelsIn(db, channelId)
        .map(({ guildId }) => guildId)
        .sort(),
    ).toEqual([guildA, guildB].sort());
    expect(ticketPanelList(db, guildB)).toEqual([]);
    expect(ticketPanelList(db, guildA)).toHaveLength(1);
  });

  it('refuses an eleventh panel and a twenty-sixth ticket type', () => {
    const db = testDatabase();
    for (let index = 0; index < ticketLimits.maxPanels; index++) panel(db);
    expect(
      createTicketPanel(
        db,
        guildA,
        'admin',
        { channelId: 'c', title: 'One more', description: '', style: 'menu' },
        1,
      ),
    ).toBe('full');
    for (let index = 0; index < ticketLimits.maxCategories; index++) type(db, 1);
    expect(addTicketCategory(db, guildA, 1, category, 'staff', 1)).toBe('full');
  });
});

describe('ticket settings', () => {
  it('defaults to one open ticket each, no transcripts and no auto-close', () => {
    const db = testDatabase();
    expect(ticketSettings(db, guildA)).toEqual({ maxOpen: 1 });
    setTicketMaxOpen(db, guildA, 3, 1);
    setTicketTranscripts(db, guildA, '300000000000000003', 2);
    setTicketAutoClose(db, guildA, 48, 3);
    expect(ticketSettings(db, guildA)).toEqual({
      maxOpen: 3,
      transcriptChannelId: '300000000000000003',
      autoCloseHours: 48,
    });
    setTicketTranscripts(db, guildA, undefined, 4);
    setTicketAutoClose(db, guildA, undefined, 5);
    expect(ticketSettings(db, guildA)).toEqual({ maxOpen: 3 });
    expect(ticketSettings(db, guildB)).toEqual({ maxOpen: 1 });
  });
});
