/**
 * Ticket custom IDs. Each names its server, so a handler checks it against the interaction's, and
 * the panel, ticket type or ticket it acts on, which the handler looks up again: an ID only says
 * which, never what may be done.
 *
 * - `tk:o:<guild>:<panel>:<type>`: a panel button that opens that type of ticket
 * - `tk:s:<guild>:<panel>`: a panel's menu (the chosen value is the type)
 * - `tk:f:<guild>:<panel>:<type>`: a type's intake form
 * - `tk:c|u|x:<guild>:<ticket>`: Claim, Unclaim and Close on a ticket's first message
 * - `tk:r:<guild>:<ticket>`: the close form (its reason)
 */

const snowflake = /^[1-9]\d{16,19}$/;
const number = /^[1-9]\d{0,8}$/;

export interface TicketPanelRef {
  guildId: string;
  panelId: number;
}

export interface TicketCategoryRef extends TicketPanelRef {
  categoryId: number;
}

export interface TicketRef {
  guildId: string;
  ticketId: number;
}

export type TicketControl = 'claim' | 'unclaim' | 'close' | 'reason';

export type TicketCustomId =
  | ({ kind: 'open' | 'form' } & TicketCategoryRef)
  | ({ kind: 'select' } & TicketPanelRef)
  | ({ kind: TicketControl } & TicketRef);

const codes = {
  open: 'o',
  form: 'f',
  select: 's',
  claim: 'c',
  unclaim: 'u',
  close: 'x',
  reason: 'r',
} as const satisfies Record<TicketCustomId['kind'], string>;

const kinds = Object.keys(codes) as TicketCustomId['kind'][];

export function encodeTicketId(id: TicketCustomId): string {
  switch (id.kind) {
    case 'open':
    case 'form':
      return `tk:${codes[id.kind]}:${id.guildId}:${id.panelId}:${id.categoryId}`;
    case 'select':
      return `tk:${codes.select}:${id.guildId}:${id.panelId}`;
    default:
      return `tk:${codes[id.kind]}:${id.guildId}:${id.ticketId}`;
  }
}

/** The ticket ID `customId` encodes, or undefined for anything else. Never throws. */
export function decodeTicketId(customId: string): TicketCustomId | undefined {
  const [prefix, code, guildId, first, second, ...extra] = customId.split(':');
  if (prefix !== 'tk' || extra.length > 0) return undefined;
  if (!guildId || !snowflake.test(guildId) || !first || !number.test(first)) return undefined;
  const kind = kinds.find((candidate) => codes[candidate] === code);
  if (kind === undefined) return undefined;
  if (kind === 'open' || kind === 'form') {
    if (!second || !number.test(second)) return undefined;
    return { kind, guildId, panelId: Number(first), categoryId: Number(second) };
  }
  if (second !== undefined) return undefined;
  if (kind === 'select') return { kind, guildId, panelId: Number(first) };
  return { kind, guildId, ticketId: Number(first) };
}

/** The ticket type a panel menu value names, or undefined. */
export function decodeTicketMenuValue(value: string | undefined): number | undefined {
  return value !== undefined && number.test(value) ? Number(value) : undefined;
}

/** A form question's input ID, from its position: `q1` to `q5`. */
export const ticketAnswerInputId = (position: number) => `q${position}`;

/** The close form's reason input. */
export const ticketReasonInputId = 'reason';
