import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { parseTicketEmoji } from '../src/features/tickets/command-kit.js';
import {
  decodeTicketId,
  decodeTicketMenuValue,
  encodeTicketId,
  type TicketCustomId,
} from '../src/features/tickets/custom-ids.js';

const guildId = fc
  .tuple(fc.integer({ min: 1, max: 9 }), fc.stringMatching(/^\d{16,19}$/))
  .map(([first, rest]) => `${first}${rest}`);
const id = fc.integer({ min: 1, max: 999_999_999 });

const ticketIds: fc.Arbitrary<TicketCustomId> = fc.oneof(
  fc.record({
    kind: fc.constantFrom('open' as const, 'form' as const),
    guildId,
    panelId: id,
    categoryId: id,
  }),
  fc.record({ kind: fc.constant('select' as const), guildId, panelId: id }),
  fc.record({
    kind: fc.constantFrom(
      'claim' as const,
      'unclaim' as const,
      'close' as const,
      'reason' as const,
    ),
    guildId,
    ticketId: id,
  }),
);

describe('ticket custom IDs', () => {
  it('decodes what it encodes, within Discord’s 100 characters', async () => {
    await fc.assert(
      fc.property(ticketIds, (ticketId) => {
        const encoded = encodeTicketId(ticketId);
        expect(encoded.length).toBeLessThanOrEqual(100);
        expect(decodeTicketId(encoded)).toEqual(ticketId);
      }),
    );
  });

  it('never throws on any input, and only accepts well-formed IDs', async () => {
    await fc.assert(
      fc.property(fc.string(), (raw) => {
        const decoded = decodeTicketId(raw);
        if (decoded) expect(encodeTicketId(decoded)).toBe(raw);
      }),
    );
  });

  it('refuses extra parts, zero or signed numbers and other prefixes', () => {
    const guild = '123456789012345678';
    expect(decodeTicketId(`tk:o:${guild}:1:2`)).toEqual({
      kind: 'open',
      guildId: guild,
      panelId: 1,
      categoryId: 2,
    });
    expect(decodeTicketId(`tk:o:${guild}:1:2:3`)).toBeUndefined();
    expect(decodeTicketId(`tk:o:${guild}:0:2`)).toBeUndefined();
    expect(decodeTicketId(`tk:c:${guild}:-1`)).toBeUndefined();
    expect(decodeTicketId(`tk:c:${guild}:1:2`)).toBeUndefined();
    expect(decodeTicketId(`gate:c:${guild}:1`)).toBeUndefined();
    expect(decodeTicketId(`tk:c:12:1`)).toBeUndefined();
  });

  it('reads menu values as ticket type numbers only', async () => {
    await fc.assert(
      fc.property(id, (value) => {
        expect(decodeTicketMenuValue(String(value))).toBe(value);
      }),
    );
    expect(decodeTicketMenuValue(undefined)).toBeUndefined();
    expect(decodeTicketMenuValue('0')).toBeUndefined();
    expect(decodeTicketMenuValue('1e3')).toBeUndefined();
  });
});

describe('ticket emoji', () => {
  const known = (emojiId: string) => emojiId === '123456789012345678';

  it('accepts one emoji or a custom emoji the bot can use', () => {
    expect(parseTicketEmoji('🎫', known)).toBe('🎫');
    expect(parseTicketEmoji(' 👍🏽 ', known)).toBe('👍🏽');
    expect(parseTicketEmoji('🇫🇷', known)).toBe('🇫🇷');
    expect(parseTicketEmoji('<:ticket:123456789012345678>', known)).toBe(
      '<:ticket:123456789012345678>',
    );
    expect(parseTicketEmoji('<a:spin:123456789012345678>', known)).toBe(
      '<a:spin:123456789012345678>',
    );
  });

  it('refuses text, several emoji and custom emoji from elsewhere', () => {
    for (const raw of ['', 'a', 'hi 🎫', '🎫🎫', '<:other:876543210987654321>', '<:x:1>']) {
      expect(parseTicketEmoji(raw, known)).toBeUndefined();
    }
  });

  it('never throws and returns only a trimmed piece of the input', async () => {
    await fc.assert(
      fc.property(fc.string(), (raw) => {
        const parsed = parseTicketEmoji(raw, known);
        if (parsed !== undefined) expect(parsed).toBe(raw.trim());
      }),
    );
  });
});
