import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { decodeGiveawayId } from '../src/features/giveaways/custom-ids.js';
import { decodePurgeId, encodePurgeId } from '../src/features/moderation/custom-ids.js';
import { decodeTicketId } from '../src/features/tickets/custom-ids.js';
import {
  type ConfirmButtonId,
  confirmKinds,
  decodeConfirmId,
  encodeConfirmId,
} from '../src/features/ui/confirm.js';

const token = fc.stringMatching(/^[1-9][0-9]{0,19}$/);
const confirmId: fc.Arbitrary<ConfirmButtonId> = fc.record({
  choice: fc.constantFrom('confirm' as const, 'cancel' as const),
  kind: fc.constantFrom(...confirmKinds),
  token,
});
const nastyToken = fc.constantFrom('', '0', '-1', '1e3', ' 1', '1 ', 'y', 'n', 'role', 'cf', '９');

/** A valid ID with one part replaced, inserted or dropped. */
const mutated = fc
  .tuple(
    confirmId.map(encodeConfirmId),
    fc.nat(),
    nastyToken,
    fc.constantFrom('replace', 'insert', 'drop'),
  )
  .map(([id, index, part, edit]) => {
    const parts = id.split(':');
    const at = index % parts.length;
    if (edit === 'replace') parts[at] = part;
    else if (edit === 'insert') parts.splice(at, 0, part);
    else parts.splice(at, 1);
    return parts.join(':');
  });

describe('confirm button id fuzz', () => {
  it('round trips every valid id within 100 characters', async () => {
    await fc.assert(
      fc.property(confirmId, (id) => {
        const encoded = encodeConfirmId(id);
        expect(encoded.length).toBeLessThanOrEqual(100);
        expect(decodeConfirmId(encoded)).toEqual(id);
      }),
    );
  });

  it('never throws, and decodes anything only to a valid id', async () => {
    const anyId = fc.oneof(
      fc.string(),
      fc.string({ unit: 'binary', maxLength: 100 }),
      mutated,
      fc
        .tuple(fc.constantFrom('confirm' as const, 'cancel' as const), token)
        .map((id) => encodePurgeId(...id)),
    );
    await fc.assert(
      fc.property(anyId, (raw) => {
        const id = decodeConfirmId(raw);
        if (!id) return;
        expect(['confirm', 'cancel']).toContain(id.choice);
        expect(confirmKinds).toContain(id.kind);
        expect(id.token).toMatch(/^[1-9][0-9]{0,19}$/);
        expect(encodeConfirmId(id)).toBe(raw);
      }),
    );
  });

  it('is never claimed by the purge, ticket or giveaway handlers', async () => {
    await fc.assert(
      fc.property(confirmId, (id) => {
        const encoded = encodeConfirmId(id);
        expect(decodePurgeId(encoded)).toBeUndefined();
        expect(decodeTicketId(encoded)).toBeUndefined();
        expect(decodeGiveawayId(encoded)).toBeNull();
      }),
    );
  });

  it('refuses unknown kinds and choices, extra parts and bad tokens', () => {
    expect(decodeConfirmId('cf:y:role:42')).toEqual({
      choice: 'confirm',
      kind: 'role',
      token: '42',
    });
    expect(decodeConfirmId('cf:n:panel:42')).toEqual({
      choice: 'cancel',
      kind: 'panel',
      token: '42',
    });
    for (const raw of [
      'cf:y:role',
      'cf:y:role:42:1',
      'cf:x:role:42',
      'cf:y:ban:42',
      'cf:y:role:0',
      'cf:y:role:-1',
      'cf:y:role:4 2',
      'mp:confirm:42',
      'CF:y:role:42',
      'cf:y:toString:42',
    ]) {
      expect(decodeConfirmId(raw), raw).toBeUndefined();
    }
  });
});
