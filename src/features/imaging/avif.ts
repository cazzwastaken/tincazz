import { limits } from './config.js';
import { ImagingError, messages } from './errors.js';

/** A real `ftyp` box holds a handful of brands; a longer one is refused unread. */
const maxFtypBytes = 256;
/** Boxes read in one file. A still picture has a few dozen. */
const maxBoxes = 4096;
/** The boxes on the way to the picture sizes: `meta` > `iprp` > `ipco` > `ispe`. */
const containers = new Set(['meta', 'iprp', 'ipco']);
/** Brands of files whose pictures are HEVC, which the bundled decoder does not have. */
const hevcBrands = new Set(['heic', 'heix', 'heim', 'heis', 'hevc', 'hevx', 'hevm', 'hevs']);

const viewOf = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.length);

function fourCc(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(...bytes.subarray(offset, offset + 4));
}

/** The brands of the `ftyp` box a file must start with, or null when there is no well-formed one. */
function ftypBrands(bytes: Uint8Array): string[] | null {
  if (bytes.length < 16 || fourCc(bytes, 4) !== 'ftyp') return null;
  const size = viewOf(bytes).getUint32(0);
  if (size < 16 || size > maxFtypBytes || size % 4 !== 0 || size > bytes.length) return null;
  const brands = [fourCc(bytes, 8)];
  for (let offset = 16; offset < size; offset += 4) brands.push(fourCc(bytes, offset));
  return brands;
}

/** Whether a file says it is AVIF, still (`avif`) or animated (`avis`), and not HEIC. */
export function isAvif(bytes: Uint8Array): boolean {
  const brands = ftypBrands(bytes);
  if (!brands || brands.some((brand) => hevcBrands.has(brand))) return false;
  return brands.includes('avif') || brands.includes('avis');
}

/**
 * Throws an `ImagingError` for an AVIF file that must not reach the decoder, from its headers
 * alone: an animated one (the decoder has no image sequences), a malformed one, and one with any
 * part over the source size limit.
 *
 * The last is needed because the size sharp reports is only the finished picture's. A file can say
 * 64 x 64 and be cut from tiles, or carry a transparency layer, thousands of pixels wide, and those
 * are decoded whole. Every such part states its size in an `ispe` box, and the decoder refuses a
 * part whose real size differs, so checking every `ispe` bounds the decode.
 */
export function checkAvif(bytes: Uint8Array): void {
  if (ftypBrands(bytes)?.includes('avis')) throw new ImagingError(messages.animatedAvif);
  const view = viewOf(bytes);
  let boxes = 0;
  let sizes = 0;

  const walk = (start: number, end: number, topLevel: boolean) => {
    let offset = start;
    while (offset < end) {
      if (++boxes > maxBoxes || end - offset < 8) throw new ImagingError(messages.notImage);
      const type = fourCc(bytes, offset + 4);
      let header = 8;
      let size = view.getUint32(offset);
      if (size === 1 && end - offset >= 16) {
        size = Number(view.getBigUint64(offset + 8));
        header = 16;
      } else if (size === 0 && topLevel) {
        // The last box of a file may run to its end.
        size = end - offset;
      }
      if (size < header || size > end - offset) throw new ImagingError(messages.notImage);
      const body = offset + header;
      offset += size;

      if (type === 'moov') throw new ImagingError(messages.animatedAvif);
      if (type === 'ispe') {
        if (offset - body < 12) throw new ImagingError(messages.notImage);
        sizes++;
        const width = view.getUint32(body + 4);
        const height = view.getUint32(body + 8);
        if (width > limits.maxSourceSide || height > limits.maxSourceSide) {
          throw new ImagingError(messages.tooManyPixels);
        }
      } else if (containers.has(type)) {
        // `meta` has 4 bytes of version and flags before its boxes.
        walk(type === 'meta' ? body + 4 : body, offset, false);
      }
    }
  };
  walk(0, bytes.length, true);
  if (sizes === 0) throw new ImagingError(messages.notImage);
}
