import * as fc from 'fast-check';
import sharp from 'sharp';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  checkUrl,
  decodeFrames,
  downloadImage,
  limits,
  messages,
  requireImage,
  sniffImage,
} from '../src/features/imaging/index.js';
import { attachmentPreview } from '../src/features/imaging/message.js';
import { pixelAt } from './support/images.js';

/** 32 x 32, left half red and right half blue, stored with a quarter turn (an `irot` box, by avifenc). */
const rotated = Buffer.from(
  'AAAAIGZ0eXBhdmlmAAAAAGF2aWZtaWYxbWlhZk1BMUEAAAD1bWV0YQAAAAAAAAAhaGRscgAAAAAAAAAAcGljdAAAAAAAAAAAAAAAAAAAAAAOcGl0bQAAAAAAAQAAAB5pbG9jAAAAAEQAAAEAAQAAAAEAAAEdAAAAMQAAAChpaW5mAAAAAAABAAAAGmluZmUCAAAAAAEAAGF2MDFDb2xvcgAAAAB0aXBycAAAAFRpcGNvAAAAFGlzcGUAAAAAAAAAIAAAACAAAAAQcGl4aQAAAAADCAgIAAAADGF2MUOBIAAAAAAAE2NvbHJuY2x4AAEADQAGgAAAAAlpcm90AQAAABhpcG1hAAAAAAAAAAEAAQUBAoMEhQAAADltZGF0EgAKCDgRP/bQENBpMiMXgmMEwAAygAAAAACrvzJQTtJPQmPFcz3hltOKs//W03PvXg==',
  'base64',
);
/** A 16 x 16 red HEIC picture (HEVC), by heif-enc. */
const heic = Buffer.from(
  'AAAAHGZ0eXBoZWljAAAAAG1pZjFoZWljbWlhZgAAAXxtZXRhAAAAAAAAACFoZGxyAAAAAAAAAABwaWN0AAAAAAAAAAAAAAAAAAAAACJpbG9jAAAAAERAAAEAAQAAAAABoAABAAAAAAAAADQAAAAjaWluZgAAAAAAAQAAABVpbmZlAgAAAAABAABodmMxAAAAAA5waXRtAAAAAAABAAAA/GlwcnAAAADcaXBjbwAAAHVodmNDAQNwAAAAkAAAAAAAHvAA/P34+AAADwNgAAEAGEABDAH//wNwAAADAJAAAAMAAAMAHroCQGEAAQApQgEBA3AAAAMAkAAAAwAAAwAeoCCBBZbqrprm4CGgwIAAAAyAAAADAIRiAAEABkQBwXPBiQAAABNjb2xybmNseAABAA0ABoAAAAAUaXNwZQAAAAAAAABAAAAAQAAAAChjbGFwAAAAEAAAAAEAAAAQAAAAAf///9AAAAAC////0AAAAAIAAAAQcGl4aQAAAAADCAgIAAAAGGlwbWEAAAAAAAAAAQABBYECAwWEAAAAPG1kYXQAAAAwKAGvEyFmY0D4EPdn/+u8Ff+Vaz/zN7HpzshHQMDSIICbQEiTXVALFhCAh3alVtz4',
  'base64',
);
/** Two separate 16 x 16 pictures in one file, red first (by heif-enc). */
const pair = Buffer.from(
  'AAAAHGZ0eXBhdmlmAAAAAG1pZjFhdmlmbWlhZgAAARhtZXRhAAAAAAAAACFoZGxyAAAAAAAAAABwaWN0AAAAAAAAAAAAAAAAAAAAADRpbG9jAAAAAERAAAIAAQAAAAABPAABAAAAAAAAACcAAgAAAAABYwABAAAAAAAAACcAAAA4aWluZgAAAAAAAgAAABVpbmZlAgAAAAABAABhdjAxAAAAABVpbmZlAgAAAAACAABhdjAxAAAAAA5waXRtAAAAAAABAAAAcWlwcnAAAABLaXBjbwAAAAxhdjFDgSACAAAAABNjb2xybmNseAABAA0ABoAAAAAUaXNwZQAAAAAAAAAQAAAAEAAAABBwaXhpAAAAAAMICAgAAAAeaXBtYQAAAAAAAAACAAEEgQIDBAACBIECAwQAAABWbWRhdBIACgg4DP/aQENBpDIZGUJjBMPPPPNAAAB1hk3a5lPBmDnZbVUyIhIACgg4DP/aQENBpDIZGUJjBMPPPPNAAAB1hk3a5lH7U7OGSePwrg==',
  'base64',
);

const makeAvif = (width: number, height: number, alpha = 1) =>
  sharp({ create: { width, height, channels: 4, background: { r: 200, g: 40, b: 40, alpha } } })
    .avif({ effort: 0, chromaSubsampling: '4:4:4' })
    .toBuffer();

const box = (type: string, ...parts: Buffer[]) => {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(8 + parts.reduce((sum, part) => sum + part.length, 0));
  head.write(type, 4, 'latin1');
  return Buffer.concat([head, ...parts]);
};
const ftyp = (major: string, ...brands: string[]) =>
  box('ftyp', Buffer.from(major), Buffer.alloc(4), Buffer.from(brands.join('')));
/** Big-endian numbers, each as `[value, bytes]`. */
const uint = (...values: [number, number][]) =>
  Buffer.concat(
    values.map(([value, bytes]) => {
      const part = Buffer.alloc(bytes);
      part.writeUIntBE(value, 0, bytes);
      return part;
    }),
  );
const versioned = (version = 0) => uint([version, 1], [0, 3]);
const ispe = (width: number, height: number) =>
  box('ispe', versioned(), uint([width, 4], [height, 4]));

interface Item {
  id: number;
  type: string;
  size?: [number, number];
  data?: Buffer;
  /** Properties besides the size, as whole boxes. */
  properties?: Buffer[];
  /** The items it is made from. */
  parts?: number[];
}

/** An AVIF file of these items; the first is the picture shown. */
function avifFile(items: Item[], extra: { meta?: Buffer[] } = {}): Buffer {
  const properties: Buffer[] = [];
  const used = items.map((item) =>
    [...(item.size ? [ispe(...item.size)] : []), ...(item.properties ?? [])].map((property) => {
      const at = properties.findIndex((known) => known.equals(property));
      return at >= 0 ? at + 1 : properties.push(property);
    }),
  );
  const id = ({ id }: Item): [number, number] => [id, 2];
  const start = ftyp('avif', 'mif1', 'avif', 'miaf');
  const meta = (dataAt: number) => {
    let at = dataAt;
    const locations = items.map((item) => {
      const length = item.data?.length ?? 0;
      at += length;
      return uint(id(item), [0, 2], [1, 2], [at - length, 4], [length, 4]);
    });
    const references = items.flatMap((item) =>
      item.parts
        ? [
            box(
              'dimg',
              uint(
                id(item),
                [item.parts.length, 2],
                ...item.parts.map((n): [number, number] => [n, 2]),
              ),
            ),
          ]
        : [],
    );
    return box(
      'meta',
      versioned(),
      box('hdlr', versioned(), Buffer.alloc(4), Buffer.from('pict'), Buffer.alloc(13)),
      box('pitm', versioned(), uint(id(items[0] as Item))),
      box('iloc', versioned(), uint([0x4400, 2], [items.length, 2]), ...locations),
      box(
        'iinf',
        versioned(),
        uint([items.length, 2]),
        ...items.map((item) =>
          box('infe', versioned(2), uint(id(item), [0, 2]), Buffer.from(`${item.type}\0`)),
        ),
      ),
      box('iref', versioned(), ...references),
      box(
        'iprp',
        box('ipco', ...properties),
        box(
          'ipma',
          versioned(),
          uint([items.length, 4]),
          ...items.map((item, n) => {
            const own = used[n] ?? [];
            return uint(id(item), [own.length, 1], ...own.map((i): [number, number] => [i, 1]));
          }),
        ),
      ),
      ...(extra.meta ?? []),
    );
  };
  const dataAt = start.length + meta(0).length + 8;
  const data = items.map((item) => item.data ?? Buffer.alloc(0));
  return Buffer.concat([start, meta(dataAt), box('mdat', ...data)]);
}

/** The headers of an AVIF holding a picture of each size, with no picture data. */
const headers = (...sizes: [number, number][]) =>
  avifFile(sizes.map((size, index) => ({ id: index + 1, type: 'av01', size })));

/** A picture sharp encoded, as an item other pictures can be made from. */
async function codedPart(width: number, height: number, says: [number, number] = [width, height]) {
  const file = await sharp({ create: { width, height, channels: 3, background: '#c82828' } })
    .avif({ effort: 0 })
    .toBuffer();
  const boxAt = (type: string) => {
    const at = file.indexOf(type) - 4;
    return file.subarray(at, at + file.readUInt32BE(at));
  };
  return (id: number): Item => ({
    id,
    type: 'av01',
    size: says,
    data: boxAt('mdat').subarray(8),
    properties: [boxAt('av1C')],
  });
}
/** A picture cut into `rows` x `columns` tiles, the items `parts`. */
const grid = (
  id: number,
  [rows, columns]: [number, number],
  size: [number, number],
  parts: number[],
): Item => ({
  id,
  type: 'grid',
  size,
  parts,
  data: uint([0, 2], [rows - 1, 1], [columns - 1, 1], [size[0], 2], [size[1], 2]),
});
/** Pictures laid over each other. */
const overlay = (id: number, size: [number, number], parts: number[]): Item => ({
  id,
  type: 'iovl',
  size,
  parts,
  data: Buffer.concat([
    uint([0, 2], [0, 4], [0, 4], [size[0], 2], [size[1], 2]),
    Buffer.alloc(4 * parts.length),
  ]),
});
const ids = (count: number, from: number) => Array.from({ length: count }, (_, n) => from + n);

/** Rewrites the size every `ispe` box of a real file states. */
function restate(file: Buffer, width: number, height: number): Buffer {
  const lying = Buffer.from(file);
  for (let at = lying.indexOf('ispe'); at >= 0; at = lying.indexOf('ispe', at + 1)) {
    lying.writeUInt32BE(width, at + 8);
    lying.writeUInt32BE(height, at + 12);
  }
  return lying;
}

function download(body: Buffer): Promise<Buffer> {
  const check = checkUrl('https://cdn.discordapp.com/attachments/1/2/a.avif');
  if (!check.ok) throw new Error('bad test url');
  return downloadImage(check, { fetch: async () => new Response(new Uint8Array(body)) });
}

const decode = (input: Buffer) => decodeFrames(input, { maxWidth: 480, upscale: false });

let still: Buffer;
beforeAll(async () => {
  still = await makeAvif(48, 24, 0.5);
});

describe('AVIF images', () => {
  it('downloads and decodes a still picture with its transparency', async () => {
    const frames = await decode(await download(still));
    expect([frames.width, frames.pageHeight, frames.pages]).toEqual([48, 24, 1]);
    const [r, g, b] = pixelAt(frames, 0, 20, 10);
    expect(Math.abs(r - 200) + Math.abs(g - 40) + Math.abs(b - 40)).toBeLessThan(15);
    expect(Math.abs((frames.data[3] ?? 0) - 128)).toBeLessThan(5);
  });

  it('turns a picture the way its file says', async () => {
    const frames = await decode(await download(rotated));
    const top = pixelAt(frames, 0, 16, 2);
    const bottom = pixelAt(frames, 0, 16, 29);
    // Counter-clockwise: the blue right half ends up on top.
    expect(top[2]).toBeGreaterThan(200);
    expect(top[0]).toBeLessThan(50);
    expect(bottom[0]).toBeGreaterThan(200);
    expect(bottom[2]).toBeLessThan(50);
  });

  it('uses the first picture of a file that holds several, not an animation of them', async () => {
    expect((await sharp(pair).metadata()).pages).toBe(2);
    const frames = await decode(await download(pair));
    expect(frames.pages).toBe(1);
    expect(pixelAt(frames, 0, 8, 8)[0]).toBeGreaterThan(200);
  });

  it('refuses an animated file with a message that says so', async () => {
    const animated = Buffer.from(still);
    animated.write('avis', 8, 'latin1');
    await expect(download(animated)).rejects.toThrow(messages.animatedAvif);
    // A sequence whose first brand is the still one.
    const track = Buffer.concat([still, box('moov', Buffer.alloc(8))]);
    await expect(download(track)).rejects.toThrow(messages.animatedAvif);
  });

  it('refuses HEIC, also when it is dressed up as AVIF', async () => {
    expect(sniffImage(heic)).toBeNull();
    await expect(download(heic)).rejects.toThrow(messages.notImage);
    expect(sniffImage(ftyp('mif1', 'mif1', 'heic', 'avif'))).toBeNull();
    const dressed = Buffer.from(heic);
    for (let at = dressed.indexOf('heic'); at >= 0; at = dressed.indexOf('heic')) {
      dressed.write('avif', at, 'latin1');
    }
    await expect(download(dressed).then(decode)).rejects.toThrow(messages.notImage);
  });

  it('refuses a picture over the size limit from its headers', async () => {
    const over = limits.maxSourceSide + 1;
    await expect(download(headers([over, 10]))).rejects.toThrow(messages.tooManyPixels);
    await expect(download(headers([10, over]))).rejects.toThrow(messages.tooManyPixels);
    expect(() => requireImage(headers([4096, 4096]))).not.toThrow();
  });

  it('refuses a small picture made of huge tiles, wherever the size is hidden', async () => {
    await expect(download(headers([64, 64], [16_000, 16_000]))).rejects.toThrow(
      messages.tooManyPixels,
    );
    // The decoder reads one of the two, and which one is not ours to guess.
    const second = Buffer.concat([
      headers([64, 64]),
      headers([16_000, 16_000]).subarray(ftyp('avif', 'mif1', 'avif', 'miaf').length),
    ]);
    await expect(download(second)).rejects.toThrow(messages.notImage);
  });

  it('decodes an ordinary grid of tiles, one tile used many times included', async () => {
    const tile = await codedPart(64, 64);
    const different = avifFile([grid(1, [8, 8], [500, 500], ids(64, 2)), ...ids(64, 2).map(tile)]);
    const repeated = avifFile([grid(1, [8, 8], [500, 500], Array(64).fill(2)), tile(2)]);
    for (const file of [different, repeated]) {
      const frames = await decode(await download(file));
      expect([frames.width, frames.pageHeight]).toEqual([480, 480]);
      expect(pixelAt(frames, 0, 470, 470)[0]).toBeGreaterThan(150);
    }
  });

  it('refuses a small picture that decodes many large ones, though each is within the limit', async () => {
    const large = await codedPart(4094, 4094);
    const four = avifFile([grid(1, [2, 2], [4096, 4096], ids(4, 2)), ...ids(4, 2).map(large)]);
    const overlaid = avifFile([overlay(1, [64, 64], ids(4, 2)), ...ids(4, 2).map(large)]);
    const nested = avifFile([
      overlay(1, [64, 64], ids(4, 2)),
      ...ids(4, 2).map((id) => grid(id, [2, 2], [4096, 4096], ids(4, 4 * id + 2))),
      ...ids(16, 10).map(large),
    ]);
    const repeated = avifFile([overlay(1, [64, 64], Array(4).fill(2)), large(2)]);
    for (const file of [four, overlaid, nested, repeated]) {
      // A real file the decoder accepts the headers of, a few kilobytes long.
      expect(file.length).toBeLessThan(10_000);
      expect((await sharp(file).metadata()).format).toBe('heif');
      await expect(download(file)).rejects.toThrow(messages.tooManyPixels);
    }
  });

  it('counts a part its picture type does not call for', () => {
    // A coded picture that claims to be made from a tiny one is still decoded itself.
    const claims = (parts: number[]) =>
      avifFile([
        ...ids(4, 1).map((id): Item => ({ id, type: 'av01', size: [4096, 4096], parts })),
        { id: 9, type: 'av01', size: [1, 1] },
      ]);
    expect(() => requireImage(claims([9]))).toThrow(messages.tooManyPixels);
    expect(() => requireImage(claims([]))).toThrow(messages.tooManyPixels);
  });

  it('refuses parts it cannot count', () => {
    const tile: Item = { id: 2, type: 'av01', size: [64, 64] };
    const bad = {
      'a part that is not there': avifFile([grid(1, [1, 2], [128, 64], [2, 3]), tile]),
      'a part without a size': avifFile([
        grid(1, [1, 2], [128, 64], [2, 3]),
        tile,
        { id: 3, type: 'av01' },
      ]),
      'a picture made from itself': avifFile([overlay(1, [64, 64], [1]), tile]),
      'two made from each other': avifFile([
        overlay(1, [64, 64], [3]),
        overlay(3, [64, 64], [1]),
        tile,
      ]),
      'the same item twice': avifFile([tile, tile]),
      'two lists of references': avifFile([tile], { meta: [box('iref', versioned())] }),
      'a list that runs past its box': avifFile([tile], {
        meta: [box('iprp', box('ipco'), box('ipma', versioned(), uint([1, 4])))],
      }),
      'more references than a file has': avifFile([
        grid(1, [1, 1], [64, 64], Array(20_000).fill(2)),
        tile,
      ]),
    };
    for (const [what, file] of Object.entries(bad)) {
      expect(() => requireImage(file), what).toThrow(messages.notImage);
    }
  });

  it('keeps the largest still with transparency and metadata', async () => {
    const side = limits.maxSourceSide;
    const file = await sharp({
      create: { width: side, height: side, channels: 4, background: '#c8282880' },
    })
      .withExif({ IFD0: { Copyright: 'someone' } })
      .withXmp('<x:xmpmeta xmlns:x="adobe:ns:meta/"/>')
      .avif({ effort: 0 })
      .toBuffer();
    expect(() => requireImage(file)).not.toThrow();
  });

  it('refuses a grid whose tiles are larger than they say', async () => {
    const lying = await codedPart(2000, 2000, [64, 64]);
    const file = avifFile([grid(1, [8, 8], [512, 512], ids(64, 2)), ...ids(64, 2).map(lying)]);
    await expect(download(file).then(decode)).rejects.toThrow(messages.notImage);
  });

  it('refuses a picture whose data is larger or smaller than its headers say', async () => {
    const large = await makeAvif(2000, 2000);
    for (const lying of [restate(large, 64, 64), restate(still, 2000, 2000)]) {
      await expect(download(lying).then(decode)).rejects.toThrow(messages.notImage);
    }
  });

  it('refuses a cut-off or damaged file with the usual message', async () => {
    for (let length = 12; length < still.length; length += 7) {
      const cut = still.subarray(0, length);
      await expect(download(Buffer.from(cut)).then(decode)).rejects.toThrow(messages.notImage);
    }
    const noSize = Buffer.concat([ftyp('avif', 'mif1'), box('mdat', Buffer.alloc(16))]);
    await expect(download(noSize)).rejects.toThrow(messages.notImage);
  });

  it('refuses a brand list that is malformed or too long to be real', () => {
    const size = (bytes: number) => {
      const file = Buffer.concat([ftyp('avif', 'mif1'), Buffer.alloc(400)]);
      file.writeUInt32BE(bytes, 0);
      return file;
    };
    for (const bytes of [0, 1, 8, 12, 18, 300, 0xffffffff]) {
      expect(sniffImage(size(bytes))).toBeNull();
    }
    expect(sniffImage(size(20))).toBe('avif');
  });

  it('never loops or fails in another way on hostile boxes', () => {
    fc.assert(
      fc.property(
        fc.array(fc.tuple(fc.nat({ max: still.length - 1 }), fc.nat({ max: 255 })), {
          minLength: 1,
          maxLength: 8,
        }),
        (changes) => {
          const file = Buffer.from(still);
          for (const [at, value] of changes) file[at] = value;
          try {
            requireImage(file);
          } catch (error) {
            expect((error as Error).name).toBe('ImagingError');
          }
        },
      ),
    );
    const many = Buffer.concat([ftyp('avif', 'mif1'), ...Array(5000).fill(box('free'))]);
    expect(() => requireImage(many)).toThrow(messages.notImage);
  });

  it('shows an attached AVIF in a message screenshot', async () => {
    const preview = await attachmentPreview(await download(still));
    expect(preview.width / preview.height).toBeCloseTo(2, 1);
  });
});
