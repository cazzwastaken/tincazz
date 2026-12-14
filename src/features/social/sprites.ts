import { heartPath } from './draw.js';

/**
 * Original cartoon props for the action animations, as SVG fragments in scene units. Each sprite
 * is drawn around its own origin and placed with `place`. Colours match the petpet hand.
 */

export const palette = {
  skin: '#f6c7a3',
  skinShade: '#e8a982',
  ink: '#4a2c1d',
  heart: '#ff5c8a',
  heartDeep: '#e0245e',
  blush: '#ff6f9a',
  star: '#ffe14d',
  white: '#ffffff',
  wood: '#c98a4b',
  woodDark: '#8a5a2b',
  toyRed: '#ff4d4d',
  toyYellow: '#ffd23f',
  feather: '#7fd1ff',
} as const;

const n = (value: number) => (Number.isFinite(value) ? Number(value.toFixed(2)) : 0);

/** Wraps `body` in a transform: moved to `x`, `y`, turned `rot` degrees, scaled, faded. */
export function place(
  body: string,
  at: {
    x: number;
    y: number;
    rot?: number;
    scale?: number;
    sx?: number;
    sy?: number;
    alpha?: number;
  },
): string {
  const sx = (at.sx ?? 1) * (at.scale ?? 1);
  const sy = (at.sy ?? 1) * (at.scale ?? 1);
  const alpha = at.alpha ?? 1;
  if (alpha <= 0.01 || sx === 0 || sy === 0) return '';
  const opacity = alpha < 1 ? ` opacity="${n(alpha)}"` : '';
  return `<g transform="translate(${n(at.x)} ${n(at.y)}) rotate(${n(at.rot ?? 0)}) scale(${n(sx)} ${n(sy)})"${opacity}>${body}</g>`;
}

/** A heart about `size` units wide, centred on the origin. */
export function heart(size: number, fill: string = palette.heart): string {
  const s = size / 100;
  return `<path d="${heartPath}" transform="scale(${n(s)}) translate(-50 -50)" fill="${fill}" stroke="${palette.white}" stroke-width="${n(2.5 / Math.max(s, 0.05))}"/>`;
}

/** A spiky comic impact star of radius `r`, centred on the origin. */
export function burst(r: number, fill: string = palette.star, points = 10): string {
  const corners: string[] = [];
  for (let i = 0; i < points * 2; i++) {
    const radius = i % 2 === 0 ? r : r * 0.55;
    const angle = (Math.PI * i) / points - Math.PI / 2;
    corners.push(`${n(Math.cos(angle) * radius)},${n(Math.sin(angle) * radius)}`);
  }
  return `<polygon points="${corners.join(' ')}" fill="${fill}" stroke="${palette.ink}" stroke-width="3" stroke-linejoin="round"/>`;
}

/** A four-point sparkle of radius `r`. */
export function sparkle(r: number, fill = '#fff6b0'): string {
  const k = r * 0.25;
  return `<path d="M0 ${-r} L${k} ${-k} L${r} 0 L${k} ${k} L0 ${r} L${-k} ${k} L${-r} 0 L${-k} ${-k} Z" fill="${fill}"/>`;
}

/** A five-point star of radius `r` (dizzy stars). */
export function star(r: number, fill: string = palette.star): string {
  const corners: string[] = [];
  for (let i = 0; i < 10; i++) {
    const radius = i % 2 === 0 ? r : r * 0.45;
    const angle = (Math.PI * i) / 5 - Math.PI / 2;
    corners.push(`${n(Math.cos(angle) * radius)},${n(Math.sin(angle) * radius)}`);
  }
  return `<polygon points="${corners.join(' ')}" fill="${fill}" stroke="${palette.ink}" stroke-width="1.5" stroke-linejoin="round"/>`;
}

/** Speed lines trailing to the left of the origin. */
export function speedLines(length: number, alpha = 1): string {
  return [-16, 0, 16]
    .map(
      (dy, i) =>
        `<path d="M${-length * (0.6 + 0.2 * i)} ${dy} H${-8}" stroke="${palette.white}" stroke-width="4" stroke-linecap="round" opacity="${n(alpha * 0.8)}"/>`,
    )
    .join('');
}

/** An open hand, palm facing the viewer, fingers pointing up (rotate to aim it). */
export function openHand(): string {
  const finger = (x: number, top: number, h: number) =>
    `<rect x="${x}" y="${top}" width="10" height="${h}" rx="5"/>`;
  return `<g fill="${palette.skin}" stroke="${palette.ink}" stroke-width="2.5" stroke-linejoin="round">
  <rect x="-9" y="10" width="18" height="30" rx="6"/>
  ${finger(-21, -30, 30)}${finger(-10, -36, 34)}${finger(1, -34, 32)}${finger(12, -27, 27)}
  <rect x="-24" y="-12" width="48" height="34" rx="14"/>
  <rect x="17" y="-6" width="10" height="24" rx="5" transform="rotate(35 22 10)"/>
  <path d="M-12 6 q12 6 24 0" fill="none" stroke-width="1.6" opacity="0.6"/>
</g>`;
}

/** A closed fist seen from the side, knuckles to the right. */
export function fist(): string {
  return `<g fill="${palette.skin}" stroke="${palette.ink}" stroke-width="2.5" stroke-linejoin="round">
  <rect x="-46" y="-10" width="30" height="20" rx="8"/>
  <rect x="-22" y="-20" width="42" height="40" rx="14"/>
  <path d="M16 -14 v28 M8 -18 v34 M0 -19 v36" fill="none" stroke-width="1.6" opacity="0.6"/>
  <rect x="-18" y="4" width="26" height="12" rx="6"/>
</g>`;
}

/** A hand with the index finger pointing right (pokes and boops). */
export function pointingHand(): string {
  return `<g fill="${palette.skin}" stroke="${palette.ink}" stroke-width="2.5" stroke-linejoin="round">
  <rect x="-50" y="-9" width="26" height="18" rx="7"/>
  <rect x="-30" y="-16" width="32" height="32" rx="12"/>
  <rect x="-6" y="-15" width="34" height="11" rx="5.5"/>
  <path d="M-24 -4 h24 M-24 4 h22" fill="none" stroke-width="1.6" opacity="0.6"/>
  <rect x="-26" y="10" width="20" height="9" rx="4.5"/>
</g>`;
}

/** A squeaky toy mallet along +x from the origin (its handle end): the head is at x 112. */
export function mallet(): string {
  return `<g stroke="${palette.ink}" stroke-width="3" stroke-linejoin="round">
  <rect x="0" y="-6" width="104" height="12" rx="6" fill="${palette.toyYellow}"/>
  <rect x="92" y="-28" width="40" height="56" rx="12" fill="${palette.toyRed}"/>
  <rect x="88" y="-28" width="10" height="56" rx="4" fill="${palette.toyYellow}"/>
  <rect x="126" y="-28" width="10" height="56" rx="4" fill="${palette.toyYellow}"/>
  <path d="M104 -18 q8 -4 16 0" fill="none" stroke="${palette.white}" stroke-width="3" opacity="0.7"/>
</g>`;
}

/** A soft feather, quill at the origin, plume along +x with a ragged edge. */
export function feather(): string {
  const points = (sign: number) =>
    Array.from({ length: 7 }, (_, i) => {
      const x = 20 + i * 10;
      const h = sign * (17 - Math.abs(i - 2.5) * 3.2);
      return [`${x} ${n(h)}`, `${x + 6} ${n(h * 0.6)}`];
    }).flat();
  const top = points(-1);
  const bottom = points(1).reverse();
  const plume = `M12 0 L${top.join(' L')} L92 0 L${bottom.join(' L')} Z`;
  const barbs = Array.from({ length: 6 }, (_, i) => {
    const x = 22 + i * 11;
    return `<path d="M${x} 0 l10 -9"/><path d="M${x} 0 l10 9"/>`;
  }).join('');
  return `<g>
  <path d="${plume}" fill="${palette.feather}" stroke="${palette.ink}" stroke-width="2.2" stroke-linejoin="round"/>
  <g fill="none" stroke="#ffffff" stroke-width="1.4" opacity="0.7">${barbs}</g>
  <path d="M0 0 H88" stroke="${palette.ink}" stroke-width="2.5" stroke-linecap="round"/>
</g>`;
}

/** Kiss lips about 40 units wide. */
export function lips(): string {
  return `<g stroke="${palette.ink}" stroke-width="2.5" stroke-linejoin="round">
  <path d="M-20 0 C-14 -12 -6 -12 0 -6 C6 -12 14 -12 20 0 C12 2 -12 2 -20 0 Z" fill="#ff3b6b"/>
  <path d="M-20 0 C-10 14 10 14 20 0 C12 2 -12 2 -20 0 Z" fill="#e0245e"/>
  <path d="M-8 -5 q3 -2 6 0" fill="none" stroke="#fff" stroke-width="2" opacity="0.7"/>
</g>`;
}

/** Cartoon jaws closing by `open` (1 wide open, 0 shut), facing right. */
export function jaws(open: number): string {
  const gap = 4 + 22 * Math.max(0, Math.min(1, open));
  const teeth = (y: number, down: boolean) =>
    Array.from({ length: 5 }, (_, i) => {
      const x = -22 + i * 11;
      const tip = down ? y + 10 : y - 10;
      return `<path d="M${x} ${y} L${x + 5.5} ${tip} L${x + 11} ${y} Z" fill="#fff" stroke="${palette.ink}" stroke-width="1.5" stroke-linejoin="round"/>`;
    }).join('');
  return `<g>
  <ellipse cx="2" cy="0" rx="30" ry="${n(gap + 2)}" fill="#5b0f22" stroke="${palette.ink}" stroke-width="2.5"/>
  <path d="M-30 ${-gap} C-30 ${-gap - 26} 34 ${-gap - 26} 34 ${-gap} Z" fill="#ff7b9c" stroke="${palette.ink}" stroke-width="2.5"/>
  ${teeth(-gap, true)}
  <path d="M-30 ${gap} C-30 ${gap + 26} 34 ${gap + 26} 34 ${gap} Z" fill="#ff7b9c" stroke="${palette.ink}" stroke-width="2.5"/>
  ${teeth(gap, false)}
</g>`;
}

/** Two pink cheek ellipses for an avatar of diameter `d` (centred on it). */
export function blush(d: number, alpha: number): string {
  if (alpha <= 0.01) return '';
  const r = d / 2;
  return `<g fill="${palette.blush}" opacity="${n(alpha * 0.75)}">
  <ellipse cx="${n(-r * 0.48)}" cy="${n(r * 0.3)}" rx="${n(r * 0.2)}" ry="${n(r * 0.11)}"/>
  <ellipse cx="${n(r * 0.48)}" cy="${n(r * 0.3)}" rx="${n(r * 0.2)}" ry="${n(r * 0.11)}"/>
</g>`;
}

/** A red handprint (after a slap). */
export function handprint(): string {
  return `<g fill="#ff3b3b" opacity="0.65">
  <ellipse cx="0" cy="6" rx="13" ry="11"/>
  <rect x="-13" y="-18" width="5.5" height="18" rx="2.75"/><rect x="-6" y="-21" width="5.5" height="21" rx="2.75"/>
  <rect x="1" y="-20" width="5.5" height="20" rx="2.75"/><rect x="8" y="-16" width="5.5" height="16" rx="2.75"/>
  <rect x="11" y="0" width="5.5" height="13" rx="2.75" transform="rotate(-40 13 6)"/>
</g>`;
}

/** A cosy blanket draped over the bottom of the scene, `width` wide. */
export function blanket(width: number, wave: number): string {
  const w = width / 2;
  const hearts = [-0.6, -0.2, 0.2, 0.6]
    .map(
      (k, i) =>
        `<g transform="translate(${n(k * w)} ${18 + (i % 2) * 14}) scale(0.16) translate(-50 -50)"><path d="${heartPath}" fill="#ffffff" opacity="0.55"/></g>`,
    )
    .join('');
  return `<g>
  <path d="M${-w} 8 C${-w * 0.5} ${n(-6 + wave)} ${w * 0.5} ${n(-6 - wave)} ${w} 8 L${w} 80 L${-w} 80 Z" fill="#ff8fb3" stroke="${palette.ink}" stroke-width="3" stroke-linejoin="round"/>
  <path d="M${-w + 6} 20 C${-w * 0.5} ${n(8 + wave)} ${w * 0.5} ${n(8 - wave)} ${w - 6} 20" fill="none" stroke="#ffd1e1" stroke-width="3" stroke-dasharray="6 6"/>
  ${hearts}
</g>`;
}

/**
 * An arm from `from` to `to` bending through `via` (scene units): a thick skin stroke with an ink
 * edge and a round hand at the end.
 */
export function arm(
  from: { x: number; y: number },
  via: { x: number; y: number },
  to: { x: number; y: number },
): string {
  const d = `M${n(from.x)} ${n(from.y)} Q${n(via.x)} ${n(via.y)} ${n(to.x)} ${n(to.y)}`;
  return `<path d="${d}" fill="none" stroke="${palette.ink}" stroke-width="19" stroke-linecap="round"/>
<path d="${d}" fill="none" stroke="${palette.skin}" stroke-width="14" stroke-linecap="round"/>
<circle cx="${n(to.x)}" cy="${n(to.y)}" r="10" fill="${palette.skin}" stroke="${palette.ink}" stroke-width="2.5"/>`;
}

/**
 * An arm hugging round a circle of radius `radius` at `center`: it runs along the outside of the
 * circle from `from` degrees to `to` degrees (0 is right, clockwise), ending in a round hand.
 */
export function wrapArm(
  center: { x: number; y: number },
  radius: number,
  from: number,
  to: number,
): string {
  const at = (deg: number) => ({
    x: center.x + radius * Math.cos((deg * Math.PI) / 180),
    y: center.y + radius * Math.sin((deg * Math.PI) / 180),
  });
  const start = at(from);
  const end = at(to);
  const sweep = to > from ? 1 : 0;
  const large = Math.abs(to - from) > 180 ? 1 : 0;
  const d = `M${n(start.x)} ${n(start.y)} A${n(radius)} ${n(radius)} 0 ${large} ${sweep} ${n(end.x)} ${n(end.y)}`;
  return `<path d="${d}" fill="none" stroke="${palette.ink}" stroke-width="17" stroke-linecap="round"/>
<path d="${d}" fill="none" stroke="${palette.skin}" stroke-width="12" stroke-linecap="round"/>
<circle cx="${n(end.x)}" cy="${n(end.y)}" r="9.5" fill="${palette.skin}" stroke="${palette.ink}" stroke-width="2.5"/>`;
}

/** A blue sweat drop. */
export function sweat(): string {
  return `<path d="M0 -12 C6 -2 9 4 9 8 A9 9 0 0 1 -9 8 C-9 4 -6 -2 0 -12 Z" fill="#8fd3ff" stroke="${palette.ink}" stroke-width="2"/>`;
}
