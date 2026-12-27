import { limits } from './config.js';
import { ImagingError, messages } from './errors.js';

/** A real `ftyp` box holds a handful of brands; a longer one is refused unread. */
const maxFtypBytes = 256;
/**
 * Boxes, items, properties and references read in one file. A still picture has a few dozen, and
 * the decoder takes at most 1,000 tiles.
 */
const maxEntries = 16_384;
/**
 * Pixels decoded for one file: the largest picture allowed and its transparency layer, with room
 * for the tiles of a grid to reach past its edges.
 */
const maxCodedPixels = 3 * limits.maxSourceSide ** 2;
/** Items that are no picture, so they have no size: Exif, XMP and links. */
const metadataTypes = new Set(['Exif', 'mime', 'uri ']);
/** Pictures with no coded data of their own, only made from others: all they cost is their parts. */
const derivedTypes = new Set(['grid', 'iovl', 'iden', 'tmap']);
/** Pictures made from pictures made from others: a real file has an overlay of grids at most. */
const maxDepth = 8;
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

/** Reads fixed-size fields of one box and refuses to read past its end. */
class BoxReader {
  private readonly view: DataView;
  public offset: number;
  public readonly end: number;

  public constructor(bytes: Uint8Array, start: number, end: number) {
    this.view = viewOf(bytes);
    this.offset = start;
    this.end = end;
  }

  /** The next `size` bytes as a big-endian number. */
  public uint(size: 1 | 2 | 4): number {
    const at = this.offset;
    if (this.end - at < size) throw new ImagingError(messages.notImage);
    this.offset += size;
    if (size === 1) return this.view.getUint8(at);
    return size === 2 ? this.view.getUint16(at) : this.view.getUint32(at);
  }
}

interface Box {
  type: string;
  start: number;
  end: number;
}

/** What a file's headers say about its items, by item ID. */
interface Items {
  types: Map<number, string>;
  /** The largest size stated for each item, in pixels. */
  areas: Map<number, number>;
  /** The items each derived picture (a grid or an overlay) is put together from. */
  parts: Map<number, number[]>;
}

/**
 * Throws an `ImagingError` for an AVIF file that must not reach the decoder, from its headers
 * alone: an animated one (the decoder has no image sequences), a malformed one, and one that would
 * take too much to decode.
 *
 * The last is needed because the size sharp reports is only the finished picture's. A file can say
 * 64 x 64 and be put together from parts thousands of pixels wide, which are decoded whole and
 * several at a time. The decoder (libheif 1.23) limits only how often one part is reused: a 1.4 KB
 * file with four different 4094 x 4094 tiles took 800 MB, and one with 16 took 2.7 s of CPU time. So each part
 * is limited to the source size, and the parts together to `maxCodedPixels`. The sizes can be
 * trusted: the decoder refuses a part whose real size is not the one its `ispe` box states.
 */
export function checkAvif(bytes: Uint8Array): void {
  if (ftypBrands(bytes)?.includes('avis')) throw new ImagingError(messages.animatedAvif);
  const budget = { left: maxEntries };
  const top = boxesIn(bytes, 0, bytes.length, budget, true);
  if (top.some((box) => box.type === 'moov')) throw new ImagingError(messages.animatedAvif);
  const meta = onlyBox(top, 'meta');
  if (!meta) throw new ImagingError(messages.notImage);
  if (codedPixels(readItems(bytes, meta, budget)) > maxCodedPixels) {
    throw new ImagingError(messages.tooManyPixels);
  }
}

/** Counts one box, item, property or reference read. */
function spend(budget: { left: number }): void {
  if (--budget.left < 0) throw new ImagingError(messages.notImage);
}

function boxesIn(
  bytes: Uint8Array,
  from: number,
  end: number,
  budget: { left: number },
  topLevel = false,
): Box[] {
  const view = viewOf(bytes);
  const found: Box[] = [];
  let offset = from;
  while (offset < end) {
    spend(budget);
    if (end - offset < 8) throw new ImagingError(messages.notImage);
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
    found.push({ type: fourCc(bytes, offset + 4), start: offset + header, end: offset + size });
    offset += size;
  }
  return found;
}

/** The box of a type a file may hold once: which of two the decoder would read is not known. */
function onlyBox(boxes: readonly Box[], type: string): Box | undefined {
  const [box, second] = boxes.filter((candidate) => candidate.type === type);
  if (second) throw new ImagingError(messages.notImage);
  return box;
}

function readItems(bytes: Uint8Array, meta: Box, budget: { left: number }): Items {
  // `meta` has 4 bytes of version and flags before its boxes, as `iref` below.
  const boxes = boxesIn(bytes, meta.start + 4, meta.end, budget);
  const iinf = onlyBox(boxes, 'iinf');
  const iprp = onlyBox(boxes, 'iprp');
  const iref = onlyBox(boxes, 'iref');
  if (!iinf || !iprp) throw new ImagingError(messages.notImage);
  const properties = boxesIn(bytes, iprp.start, iprp.end, budget);
  const ipco = onlyBox(properties, 'ipco');
  if (!ipco) throw new ImagingError(messages.notImage);

  const items: Items = { types: new Map(), areas: new Map(), parts: new Map() };

  const infoReader = new BoxReader(bytes, iinf.start, iinf.end);
  const wideCount = infoReader.uint(4) >>> 24 !== 0;
  infoReader.uint(wideCount ? 4 : 2);
  for (const infe of boxesIn(bytes, infoReader.offset, iinf.end, budget)) {
    const reader = new BoxReader(bytes, infe.start, infe.end);
    const version = reader.uint(4) >>> 24;
    // Older versions name no type; no AVIF has them.
    if (version < 2) throw new ImagingError(messages.notImage);
    const id = reader.uint(version === 2 ? 2 : 4);
    reader.uint(2);
    const type = fourCc(bytes, reader.offset);
    reader.uint(4);
    if (items.types.has(id)) throw new ImagingError(messages.notImage);
    items.types.set(id, type);
  }

  /** The size each property states, 0 for one that is no size. Properties are numbered from 1. */
  const areas = boxesIn(bytes, ipco.start, ipco.end, budget).map((property) => {
    if (property.type !== 'ispe') return 0;
    const reader = new BoxReader(bytes, property.start, property.end);
    reader.uint(4);
    const width = reader.uint(4);
    const height = reader.uint(4);
    if (width > limits.maxSourceSide || height > limits.maxSourceSide) {
      throw new ImagingError(messages.tooManyPixels);
    }
    return width * height;
  });
  for (const ipma of properties) {
    if (ipma.type !== 'ipma') continue;
    const reader = new BoxReader(bytes, ipma.start, ipma.end);
    const head = reader.uint(4);
    const wideId = head >>> 24 !== 0;
    const wideIndex = (head & 1) !== 0;
    for (let count = reader.uint(4); count > 0; count--) {
      spend(budget);
      const id = reader.uint(wideId ? 4 : 2);
      for (let used = reader.uint(1); used > 0; used--) {
        spend(budget);
        // The top bit says whether the property is essential.
        const index = wideIndex ? reader.uint(2) & 0x7fff : reader.uint(1) & 0x7f;
        items.areas.set(id, Math.max(items.areas.get(id) ?? 0, areas[index - 1] ?? 0));
      }
    }
  }

  if (iref) {
    const wideId = new BoxReader(bytes, iref.start, iref.end).uint(4) >>> 24 !== 0;
    for (const reference of boxesIn(bytes, iref.start + 4, iref.end, budget)) {
      if (reference.type !== 'dimg') continue;
      const reader = new BoxReader(bytes, reference.start, reference.end);
      const id = reader.uint(wideId ? 4 : 2);
      const parts = items.parts.get(id) ?? [];
      items.parts.set(id, parts);
      for (let count = reader.uint(2); count > 0; count--) {
        spend(budget);
        parts.push(reader.uint(wideId ? 4 : 2));
      }
    }
  }
  return items;
}

/**
 * The pixels decoded if every picture in the file were: a part counts each time it is used, and
 * the transparency layer is a picture of its own. More than one decode does, never less.
 */
function codedPixels({ types, areas, parts }: Items): number {
  const known = new Map<number, number>();
  const cost = (id: number, depth: number): number => {
    const seen = known.get(id);
    if (seen !== undefined) return seen;
    const type = types.get(id);
    // Made from an item that is not there, or (as deep as can be) from itself.
    if (type === undefined || depth > maxDepth) throw new ImagingError(messages.notImage);
    const area = areas.get(id) ?? 0;
    if (area === 0 && !metadataTypes.has(type)) throw new ImagingError(messages.notImage);
    let total = derivedTypes.has(type) ? 0 : area;
    for (const part of parts.get(id) ?? []) total += cost(part, depth + 1);
    known.set(id, total);
    return total;
  };
  const used = new Set([...parts.values()].flat());
  let total = 0;
  for (const id of types.keys()) {
    const pixels = cost(id, 0);
    if (!used.has(id)) total += pixels;
  }
  if (total === 0) throw new ImagingError(messages.notImage);
  return total;
}
