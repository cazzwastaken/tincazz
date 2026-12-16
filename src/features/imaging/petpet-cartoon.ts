import sharp from 'sharp';
import type { Raster } from './raster.js';

/** One pat of `/hand`: this many frames of `delay` ms. */
export const cartoonCycle = { frames: 10, delay: 60 } as const;

/** How far the pat presses at frame `index` of the cycle: 0 at rest to 1 fully squished. */
export function cartoonSqueeze(index: number): number {
  return (1 - Math.cos((2 * Math.PI * index) / cartoonCycle.frames)) / 2;
}

/** The image's box in a `size` canvas at squeeze `s`: wider and shorter, standing on the bottom. */
export function cartoonBox(size: number, s: number) {
  const base = size * 0.74;
  const width = Math.round(base * (1 + 0.14 * s));
  const height = Math.round(base * (1 - 0.24 * s));
  return { left: Math.round(size * 0.55 - width / 2), top: size - height, width, height };
}

const skin = '#f6c7a3';
const ink = '#4a2c1d';

/**
 * An original cartoon hand reaching in from the top left, palm down, fingers resting on the head.
 * Drawn in a 100 x 100 box, moved down by `dy` units.
 */
function handSvg(size: number, dy: number): Buffer {
  const finger = (x: number, length: number) =>
    `<rect x="${x}" y="10" width="10" height="${length}" rx="5"/>`;
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 100 100">
  <g transform="translate(0 ${dy.toFixed(2)}) rotate(-6 58 14)" stroke-linecap="round" stroke-linejoin="round">
    <path d="M44 8 L6 -30" stroke="${ink}" stroke-width="24"/>
    <path d="M44 8 L6 -30" stroke="${skin}" stroke-width="19.5"/>
    <g fill="${skin}" stroke="${ink}" stroke-width="2.2">
      <ellipse cx="58" cy="13" rx="27" ry="11"/>
      ${finger(36, 22)}
      ${finger(47, 25)}
      ${finger(58, 24)}
      ${finger(69, 20)}
      <rect x="22" y="4" width="9" height="20" rx="4.5" transform="rotate(28 26 6)"/>
    </g>
    <path d="M50 6 q8 -3 16 0" fill="none" stroke="${ink}" stroke-width="1.4" opacity="0.6"/>
  </g>
</svg>`);
}

/** The cartoon hand's frames on a `size` canvas, each lowered onto the top of the squished head. */
export async function cartoonHands(size: number): Promise<Raster[]> {
  const rest = cartoonBox(size, 0).top;
  const hands: Raster[] = [];
  for (let k = 0; k < cartoonCycle.frames; k++) {
    const s = cartoonSqueeze(k);
    // The hand follows the top of the head, and lifts a little more when it lets go.
    const dyPx = cartoonBox(size, s).top - rest - size * 0.05 * (1 - s);
    const { data, info } = await sharp(handSvg(size, (dyPx * 100) / size))
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    hands.push({ data, width: info.width, height: info.height });
  }
  return hands;
}
