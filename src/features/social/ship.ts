import { createHash } from 'node:crypto';
import { cleanDisplayName, graphemes, nameGraphemes } from '../ui/names.js';

/**
 * Changing the salt reshuffles every pair's result, which players notice: keep it. The golden
 * values in `test/social-ship.test.ts` pin it.
 */
const shipSalt = 'tincazz-ship-v1';

/** Chances per thousand pairs of the two special results; everything else is 1-99, uniform. */
export const shipOdds = { perfectPerMille: 4, zeroPerMille: 4 } as const;

/** What shipping someone with themselves always gives. */
export const selfShipPercent = 100;

function pairHash(a: string, b: string): Buffer {
  const [low, high] = a < b ? [a, b] : [b, a];
  return createHash('sha256').update(`${shipSalt}:${low}:${high}`).digest();
}

/**
 * The love percentage of two user IDs, 0 to 100: the same for a pair whichever way round it is
 * asked, forever. 100 and 0 are rare (`shipOdds`), the rest spread evenly over 1-99 so results
 * feel varied. A user with themselves is `selfShipPercent`.
 */
export function shipPercent(a: string, b: string): number {
  if (a === b) return selfShipPercent;
  const hash = pairHash(a, b);
  const roll = hash.readUInt32BE(0) % 1000;
  if (roll < shipOdds.perfectPerMille) return 100;
  if (roll < shipOdds.perfectPerMille + shipOdds.zeroPerMille) return 0;
  return 1 + (hash.readUInt32BE(4) % 99);
}

/**
 * Thai and Lao vowels written before the consonant they follow in speech (เ แ โ ใ ไ, ເ ແ ໂ ໃ ໄ):
 * each is a grapheme of its own, so a cut right after one would strand it from its consonant.
 */
const leadingVowel = /^[\u0E40-\u0E44\u0EC0-\u0EC4]$/u;
/**
 * A grapheme ending in a virama or coeng (Indic, Sinhala, Khmer, Myanmar) or a ZWJ joins its
 * consonant to the next grapheme's: cut after it and a half consonant is left.
 */
const joinsNext =
  /[\u094D\u09CD\u0A4D\u0ACD\u0B4D\u0BCD\u0C4D\u0CCD\u0D4D\u0DCA\u17D2\u1039\u200D]$/u;

/**
 * Whether cutting `parts` before index `at` splits a written unit the segmenter left in two: a
 * leading vowel from its consonant, a joined consonant from the next, or a mark from its base.
 */
function splitsUnit(parts: readonly string[], at: number): boolean {
  const before = parts[at - 1] ?? '';
  const after = parts[at] ?? '';
  return leadingVowel.test(before) || joinsNext.test(before) || /^\p{M}/u.test(after);
}

/**
 * The couple name: the first half of `a` and the second half of `b` (by graphemes, so emoji and
 * accents stay whole; at least one from each), with a letter they share at the seam said once.
 * A cut never splits a written unit the segmenter left in two (`splitsUnit`: a Thai or Lao leading
 * vowel, a virama's joined consonant, a vowel sign): it moves later in the first name and earlier
 * in the second. Names are cleaned first (`cleanDisplayName`) and
 * the result is at most `nameGraphemes`.
 */
export function blendNames(a: string, b: string): string {
  const first = graphemes(cleanDisplayName(a));
  const second = graphemes(cleanDisplayName(b));
  let headEnd = Math.ceil(first.length / 2);
  while (headEnd < first.length && splitsUnit(first, headEnd)) headEnd++;
  let tailStart = Math.floor(second.length / 2);
  while (tailStart > 0 && splitsUnit(second, tailStart)) tailStart--;
  const head = first.slice(0, headEnd);
  const tail = second.slice(tailStart);
  while (head.length > 1 && /\s/u.test(head.at(-1) ?? '')) head.pop();
  while (tail.length > 1 && /\s/u.test(tail[0] ?? '')) tail.shift();
  if (
    head.length > 1 &&
    tail.length > 1 &&
    !splitsUnit(second, second.length - tail.length + 1) &&
    head.at(-1)?.toLowerCase() === tail[0]?.toLowerCase()
  ) {
    tail.shift();
  }
  return [...head, ...tail].slice(0, nameGraphemes).join('');
}

export type ShipBand =
  | 'self'
  | 'zero'
  | 'low'
  | 'meh'
  | 'maybe'
  | 'sparks'
  | 'soulmates'
  | 'perfect';

/** The verdict lines of each band; a pair always gets the same one. */
export const shipVerdicts: Record<ShipBand, readonly string[]> = {
  self: ['Self-love is the best love.', 'A perfect match, obviously.'],
  zero: ['Absolutely not. The stars filed a restraining order.', 'Zero. Not even as a joke.'],
  low: ['Not happening.', 'Some things are better left unshipped.', 'Ouch. Maybe stay friends?'],
  meh: ['Friend zone, population: you two.', 'Mostly just vibes.', "It's a stretch."],
  maybe: ["There's something there. Maybe.", 'Could work with snacks involved.', 'Slow burn?'],
  sparks: ['Ooh, sparks!', 'Somebody is blushing.', 'This could be something.'],
  soulmates: ['Soulmates in the making.', 'Get a room, you two.', 'Practically married.'],
  perfect: ['A perfect match. Book the venue.', '100%. It was always meant to be.'],
};

/** The band of a percentage: 0 and 100 are their own, then steps of 20. */
export function shipBand(percent: number, self = false): ShipBand {
  if (self) return 'self';
  if (percent <= 0) return 'zero';
  if (percent >= 100) return 'perfect';
  if (percent < 20) return 'low';
  if (percent < 40) return 'meh';
  if (percent < 60) return 'maybe';
  if (percent < 80) return 'sparks';
  return 'soulmates';
}

/** The verdict of a pair: its band's line picked by the pair hash, so it never changes. */
export function shipVerdict(a: string, b: string): string {
  const self = a === b;
  const lines = shipVerdicts[shipBand(shipPercent(a, b), self)];
  const pick = pairHash(a, b).readUInt32BE(8) % lines.length;
  return lines[pick] ?? lines[0] ?? '';
}

/** Everything a ship shows, from the two IDs (in the order given) and their display names. */
export interface Ship {
  percent: number;
  name: string;
  verdict: string;
  band: ShipBand;
  self: boolean;
  /** decoration seed (background confetti), stable per pair */
  seed: number;
}

export function ship(
  first: { id: string; name: string },
  second: { id: string; name: string },
): Ship {
  const self = first.id === second.id;
  const percent = shipPercent(first.id, second.id);
  return {
    percent,
    name: self ? cleanDisplayName(first.name) : blendNames(first.name, second.name),
    verdict: shipVerdict(first.id, second.id),
    band: shipBand(percent, self),
    self,
    seed: pairHash(first.id, second.id).readUInt32BE(12),
  };
}
