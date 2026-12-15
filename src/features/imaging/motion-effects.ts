import sharp from 'sharp';
import { animate, loopCycles } from './effect-kit.js';
import type { FrameBudget, Frames } from './frames.js';
import { rawInput } from './raster.js';

// Moving effects beyond spin and shake: zoom, bounce, slide and fade. A still image becomes a short
// loop; an animation plays through with the motion over its playback (repeated when it is shorter
// than the still loop, as far as the frame limits allow).

// Frame counts for a still are kept near spin's 20: GIF encoding (about half a second a frame for a
// tall photo, where every pixel changes) costs far more than drawing, and must fit the job timeout.
const motion = {
  /** zoom: the last frame is held for `hold` ms on a still, before it starts over */
  zoom: { frames: 16, delay: 60, hold: 700, scale: 2.5 },
  bounce: { frames: 16, delay: 40, msPerCycle: 640 },
  slide: { frames: 18, delay: 70, msPerCycle: 1260 },
  fade: { frames: 16, delay: 75, msPerCycle: 1200 },
} as const;

/** The crop of a `width` x `height` frame zoomed in `scale` times about its centre. */
export function zoomCrop(width: number, height: number, scale: number) {
  const cropWidth = Math.max(1, Math.min(width, Math.round(width / scale)));
  const cropHeight = Math.max(1, Math.min(height, Math.round(height / scale)));
  return {
    left: Math.floor((width - cropWidth) / 2),
    top: Math.floor((height - cropHeight) / 2),
    width: cropWidth,
    height: cropHeight,
  };
}

/**
 * A dramatic zoom into the centre, speeding up to 2.5 times; a still holds the closest frame for a
 * moment before it starts over. An animation zooms in over its playback.
 */
export async function zoom(
  frames: Frames,
  signal: AbortSignal | undefined,
  budget?: FrameBudget,
): Promise<Frames> {
  const { width, pageHeight } = frames;
  const out = await animate(
    frames,
    motion.zoom,
    signal,
    ({ page, index, count }) => {
      const t = count === 1 ? 1 : index / (count - 1);
      const scale = 1 + (motion.zoom.scale - 1) * t * t;
      if (scale === 1) return Buffer.from(page);
      return sharp(page, rawInput(width, pageHeight))
        .extract(zoomCrop(width, pageHeight, scale))
        .resize(width, pageHeight, { fit: 'fill' })
        .raw()
        .toBuffer();
    },
    budget,
  );
  if (frames.pages === 1) out.delay[out.delay.length - 1] = motion.zoom.hold;
  return out;
}

/**
 * Copies `src` (`srcWidth` x `srcHeight`) into the transparent page `out` (`width` wide) with its
 * top-left corner at `left`, `top`, clipped to the page.
 */
function place(
  out: Buffer,
  page: { width: number; height: number },
  src: { data: Buffer; width: number; height: number },
  left: number,
  top: number,
): void {
  const x0 = Math.max(0, left);
  const x1 = Math.min(page.width, left + src.width);
  if (x1 <= x0) return;
  for (let y = Math.max(0, top); y < Math.min(page.height, top + src.height); y++) {
    const s = ((y - top) * src.width + (x0 - left)) * 4;
    src.data.copy(out, (y * page.width + x0) * 4, s, s + (x1 - x0) * 4);
  }
}

/**
 * The image (at 75%) bouncing off the bottom of the frame, squashing a little as it lands. About
 * one bounce per 0.64 s.
 */
export function bounce(
  frames: Frames,
  signal: AbortSignal | undefined,
  budget?: FrameBudget,
): Promise<Frames> {
  const { width, pageHeight } = frames;
  const baseWidth = Math.max(1, Math.round(width * 0.75));
  const baseHeight = Math.max(1, Math.round(pageHeight * 0.75));
  return animate(
    frames,
    motion.bounce,
    signal,
    async ({ page, index, count, total }) => {
      const bounces = loopCycles(total, motion.bounce.msPerCycle, count);
      // 0 on the ground, 1 at the top of the bounce.
      const height = Math.abs(Math.sin((Math.PI * bounces * index) / count));
      const squash = height < 0.3 ? 0.15 * (1 - height / 0.3) : 0;
      const w = Math.max(1, Math.round(baseWidth * (1 + squash * 0.6)));
      const h = Math.max(1, Math.round(baseHeight * (1 - squash)));
      const data = await sharp(page, rawInput(width, pageHeight))
        .resize(w, h, { fit: 'fill' })
        .raw()
        .toBuffer();
      const out = Buffer.alloc(page.length);
      const top = Math.round((pageHeight - baseHeight) * (1 - height)) + baseHeight - h;
      place(
        out,
        { width, height: pageHeight },
        { data, width: w, height: h },
        (width - w) >> 1,
        top,
      );
      return out;
    },
    budget,
  );
}

/** Scrolls sideways in a seamless loop, what leaves on the left coming back on the right. */
export function slide(
  frames: Frames,
  signal: AbortSignal | undefined,
  budget?: FrameBudget,
): Promise<Frames> {
  const { width } = frames;
  const rowBytes = width * 4;
  return animate(
    frames,
    motion.slide,
    signal,
    ({ page, index, count, total }) => {
      const passes = loopCycles(total, motion.slide.msPerCycle, count);
      const shift = Math.round((width * passes * index) / count) % width;
      if (shift === 0) return Buffer.from(page);
      const out = Buffer.alloc(page.length);
      const cut = shift * 4;
      for (let row = 0; row < page.length; row += rowBytes) {
        page.copy(out, row, row + cut, row + rowBytes);
        page.copy(out, row + rowBytes - cut, row, row + cut);
      }
      return out;
    },
    budget,
  );
}

/** Fades to black and back in a smooth loop, about once per 1.2 s. */
export function fade(
  frames: Frames,
  signal: AbortSignal | undefined,
  budget?: FrameBudget,
): Promise<Frames> {
  return animate(
    frames,
    motion.fade,
    signal,
    ({ page, index, count, total }) => {
      const cycles = loopCycles(total, motion.fade.msPerCycle, count);
      const keep = Math.round(128 * (1 + Math.cos((2 * Math.PI * cycles * index) / count)));
      const out = Buffer.alloc(page.length);
      for (let i = 0; i < page.length; i += 4) {
        out[i] = ((page[i] ?? 0) * keep) >> 8;
        out[i + 1] = ((page[i + 1] ?? 0) * keep) >> 8;
        out[i + 2] = ((page[i + 2] ?? 0) * keep) >> 8;
        out[i + 3] = page[i + 3] ?? 0;
      }
      return out;
    },
    budget,
  );
}
