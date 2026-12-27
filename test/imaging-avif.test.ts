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
const ispe = (width: number, height: number) => {
  const body = Buffer.alloc(12);
  body.writeUInt32BE(width, 4);
  body.writeUInt32BE(height, 8);
  return box('ispe', body);
};
/** The headers of an AVIF whose picture says `sizes`, with no picture data. */
const headers = (...sizes: [number, number][]) =>
  Buffer.concat([
    ftyp('avif', 'mif1', 'avif', 'miaf'),
    box('meta', Buffer.alloc(4), box('iprp', box('ipco', ...sizes.map((size) => ispe(...size))))),
  ]);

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
    const second = Buffer.concat([
      headers([64, 64]),
      box('meta', Buffer.alloc(4), box('iprp', box('ipco', ispe(16_000, 16_000)))),
    ]);
    await expect(download(second)).rejects.toThrow(messages.tooManyPixels);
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
