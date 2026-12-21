/**
 * Giveaway button custom IDs. Each names its server, so a handler checks it against the
 * interaction's, and the giveaway, which the handler looks up again: an ID only says which
 * giveaway, never what may be done.
 *
 * - `gw:e:<guild>:<giveaway>`: Enter (Grab it for a drop) on the card
 * - `gw:l:<guild>:<giveaway>`: Leave, on the private "You're in" answer
 * - `gw:p:<guild>:<giveaway>`: Entrants on the card; `gw:p:<guild>:<giveaway>:<page>` pages the
 *   private list (pages from 0)
 * - `gw:d:<guild>:<giveaway>`: Details on the card
 * - `gw:c:<guild>:<giveaway>`: Claim, on the winners announcement
 */

const snowflake = /^[1-9]\d{16,19}$/;
const number = /^[1-9]\d{0,8}$/;
const pageNumber = /^(0|[1-9]\d{0,5})$/;

export type GiveawayButton = 'enter' | 'leave' | 'entrants' | 'details' | 'claim';

export type GiveawayCustomId =
  | { kind: 'entrants'; guildId: string; giveawayId: number; page?: number }
  | { kind: Exclude<GiveawayButton, 'entrants'>; guildId: string; giveawayId: number };

const codes = {
  enter: 'e',
  leave: 'l',
  entrants: 'p',
  details: 'd',
  claim: 'c',
} as const satisfies Record<GiveawayButton, string>;

const kinds = Object.keys(codes) as GiveawayButton[];

export function encodeGiveawayId(id: GiveawayCustomId): string {
  const base = `gw:${codes[id.kind]}:${id.guildId}:${id.giveawayId}`;
  return id.kind === 'entrants' && id.page !== undefined ? `${base}:${id.page}` : base;
}

/** The giveaway button `customId` encodes, or null for anything else. Never throws. */
export function decodeGiveawayId(customId: string): GiveawayCustomId | null {
  const [prefix, code, guildId, giveaway, page, ...extra] = customId.split(':');
  if (prefix !== 'gw' || extra.length > 0) return null;
  if (!guildId || !snowflake.test(guildId) || !giveaway || !number.test(giveaway)) return null;
  const kind = kinds.find((candidate) => codes[candidate] === code);
  if (kind === undefined) return null;
  const giveawayId = Number(giveaway);
  if (kind === 'entrants') {
    if (page === undefined) return { kind, guildId, giveawayId };
    return pageNumber.test(page) ? { kind, guildId, giveawayId, page: Number(page) } : null;
  }
  return page === undefined ? { kind, guildId, giveawayId } : null;
}
