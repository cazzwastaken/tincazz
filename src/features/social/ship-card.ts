import { avatarDisc, type DrawnResult, encodeDrawn, type Frames } from '../imaging/index.js';
import { cardName } from './coverage.js';
import {
  blendAt,
  fittedLabel,
  heartPath,
  plainFont,
  seeded,
  svgDocument,
  svgRaster,
} from './draw.js';
import type { Ship } from './ship.js';

/** The ship card at scale 1, in pixels. */
export const shipCard = {
  width: 512,
  height: 320,
  avatarSize: 132,
  /** avatar centres */
  left: { x: 116, y: 150 },
  right: { x: 396, y: 150 },
  heart: { x: 256, y: 146, size: 124 },
  bar: { x: 106, y: 236, width: 300, height: 16 },
  nameBox: { top: 12, height: 58, width: 470 },
  /** one line, clear of the meter (which ends at 252) and the bottom edge */
  verdictBox: { top: 264, height: 40, width: 470 },
  nameSizes: [48, 42, 36, 30, 26],
  verdictSizes: [24, 22, 20, 18],
} as const;

const colors = {
  top: '#2b1438',
  bottom: '#5a1c4d',
  ring: '#ffe3ee',
  love: '#ff4f86',
  loveDeep: '#d61f5b',
  empty: '#3d2147',
  heartLine: '#ffd1e1',
  crack: '#2b1438',
  barBack: '#2a1233',
  name: '#ffffff',
  nameOutline: '#7d1f4f',
  verdict: '#ffd6e6',
} as const;

/** Faint hearts scattered over the background, the same for a given seed. */
function confetti(seed: number): string {
  const random = seeded(seed);
  const parts: string[] = [];
  for (let i = 0; i < 18; i++) {
    const x = random() * shipCard.width;
    const y = random() * shipCard.height;
    const s = 8 + random() * 16;
    const r = (random() - 0.5) * 50;
    parts.push(
      `<path d="${heartPath}" transform="translate(${x.toFixed(1)} ${y.toFixed(1)}) rotate(${r.toFixed(1)}) scale(${(s / 100).toFixed(3)}) translate(-50 -50)" fill="#ff8fb5" opacity="${(0.05 + random() * 0.08).toFixed(3)}"/>`,
    );
  }
  return parts.join('');
}

/**
 * The heart between the avatars: filled from the bottom to `percent`, cracked under 30, split in
 * two at 0, glowing with sparkles at 100. Drawn in a 100 x 100 box placed by `transform`.
 */
export function heartSvg(percent: number, transform: string): string {
  const level = 90 - (84 * Math.max(0, Math.min(100, percent))) / 100;
  const fill = `<defs>
  <linearGradient id="love" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="${colors.love}"/><stop offset="1" stop-color="${colors.loveDeep}"/>
  </linearGradient>
  <clipPath id="level"><rect x="0" y="${level.toFixed(2)}" width="100" height="100"/></clipPath>
  <clipPath id="leftHalf"><path d="M0 0 H50 L44 34 L56 50 L45 66 L52 100 H0 Z"/></clipPath>
  <clipPath id="rightHalf"><path d="M100 0 H50 L44 34 L56 50 L45 66 L52 100 H100 Z"/></clipPath>
</defs>`;
  const body = `<path d="${heartPath}" fill="${colors.empty}"/>
  <path d="${heartPath}" fill="url(#love)" clip-path="url(#level)"/>
  <path d="M26 22 C20 26 18 32 19 38" stroke="#fff" stroke-width="4" stroke-linecap="round" fill="none" opacity="0.55"/>
  <path d="${heartPath}" fill="none" stroke="${colors.heartLine}" stroke-width="3.5" stroke-linejoin="round"/>`;
  if (percent <= 0) {
    // Broken: the two halves pulled apart and tilted.
    return `<g transform="${transform}">${fill}
  <g transform="translate(-5 2) rotate(-7 50 90)" clip-path="url(#leftHalf)">${body}</g>
  <g transform="translate(5 2) rotate(7 50 90)" clip-path="url(#rightHalf)">${body}</g></g>`;
  }
  const crack =
    percent < 30
      ? `<path d="M50 20 L44 34 L56 50 L45 66 L50 84" stroke="${colors.crack}" stroke-width="4" stroke-linejoin="miter" fill="none"/>`
      : '';
  const sparkles =
    percent >= 100
      ? [
          [4, 10, 1],
          [94, 6, 0.8],
          [100, 60, 0.7],
          [-2, 70, 0.6],
        ]
          .map(
            ([x, y, s]) =>
              `<path d="M0 -10 L2.5 -2.5 L10 0 L2.5 2.5 L0 10 L-2.5 2.5 L-10 0 L-2.5 -2.5 Z" fill="#fff6b0" transform="translate(${x} ${y}) scale(${s})"/>`,
          )
          .join('')
      : '';
  const glow =
    percent >= 100
      ? `<path d="${heartPath}" fill="none" stroke="#ffb3cc" stroke-width="12" opacity="0.35"/>`
      : '';
  return `<g transform="${transform}">${fill}${glow}${body}${crack}${sparkles}</g>`;
}

/** The meter under the heart: a rounded track filled to `percent`. */
function barSvg(percent: number): string {
  const { x, y, width, height } = shipCard.bar;
  const filled = (width * Math.max(0, Math.min(100, percent))) / 100;
  const r = height / 2;
  return `<defs><linearGradient id="bar" x1="0" y1="0" x2="1" y2="0">
  <stop offset="0" stop-color="#ff9ec0"/><stop offset="1" stop-color="${colors.loveDeep}"/>
</linearGradient><clipPath id="track"><rect x="${x}" y="${y}" width="${width}" height="${height}" rx="${r}"/></clipPath></defs>
<rect x="${x - 3}" y="${y - 3}" width="${width + 6}" height="${height + 6}" rx="${r + 3}" fill="${colors.barBack}" stroke="${colors.ring}" stroke-opacity="0.5" stroke-width="2"/>
<rect x="${x}" y="${y}" width="${filled.toFixed(1)}" height="${height}" fill="url(#bar)" clip-path="url(#track)"/>`;
}

/** Everything static on the card at scale 1: background, avatar rings, heart and meter. */
function cardSvg(info: Ship, scale: number): string {
  const { width, height, avatarSize, left, right, heart } = shipCard;
  const ring = (c: { x: number; y: number }) =>
    `<circle cx="${c.x}" cy="${c.y}" r="${avatarSize / 2 + 10}" fill="#ff7aa8" opacity="0.18"/>
<circle cx="${c.x}" cy="${c.y}" r="${avatarSize / 2 + 4}" fill="${colors.ring}"/>`;
  const percent = info.percent;
  const hs = heart.size / 100;
  const body = `<defs><linearGradient id="bg" x1="0" y1="0" x2="0.4" y2="1">
  <stop offset="0" stop-color="${colors.top}"/><stop offset="1" stop-color="${colors.bottom}"/>
</linearGradient></defs>
<rect width="${width}" height="${height}" fill="url(#bg)"/>
${confetti(info.seed)}
${ring(left)}${ring(right)}
${heartSvg(percent, `translate(${heart.x - heart.size / 2} ${heart.y - heart.size / 2}) scale(${hs})`)}
${barSvg(percent)}`;
  return svgDocument(Math.round(width * scale), Math.round(height * scale), width, height, body);
}

/**
 * Draws the ship card at `scale`: the two avatars in rings, the heart with the percentage, the
 * meter, the couple name above and the verdict below. One still frame.
 */
export async function drawShipCard(
  avatars: readonly [Buffer | null, Buffer | null],
  info: Ship,
  scale = 1,
): Promise<Frames> {
  const s = (n: number) => Math.round(n * scale);
  const { width, height, avatarSize, left, right, heart, nameBox, verdictBox } = shipCard;
  const page = { width: s(width), height: s(height) };
  const size = s(avatarSize);
  const couple = cardName(info.name);
  const [base, first, second, name, percent, verdict] = await Promise.all([
    svgRaster(cardSvg(info, scale)),
    avatarDisc(avatars[0], size),
    avatarDisc(avatars[1], size),
    // A name the bundled fonts cannot draw is left off; the message text carries it.
    couple === null
      ? null
      : fittedLabel(
          couple,
          shipCard.nameSizes.map(s),
          { width: s(nameBox.width), height: s(nameBox.height) },
          { fill: colors.name, outline: colors.nameOutline },
          true,
        ),
    fittedLabel(
      `${info.percent}%`,
      [s(34), s(30), s(26)],
      { width: s(heart.size * 0.7), height: s(heart.size * 0.4) },
      { fill: '#ffffff', outline: colors.crack },
      true,
    ),
    fittedLabel(
      info.verdict,
      shipCard.verdictSizes.map(s),
      {
        width: s(verdictBox.width),
        height: s(verdictBox.height),
      },
      { fill: colors.verdict, font: plainFont(s(shipCard.verdictSizes[0])) },
      true,
    ),
  ]);
  const data = base.data;
  blendAt(data, page, first, s(left.x) - size / 2, s(left.y) - size / 2);
  blendAt(data, page, second, s(right.x) - size / 2, s(right.y) - size / 2);
  if (name) {
    blendAt(
      data,
      page,
      name,
      (page.width - name.width) / 2,
      s(nameBox.top) + (s(nameBox.height) - name.height) / 2,
    );
  }
  // The percentage sits in the round middle of the heart, a little above its centre.
  blendAt(data, page, percent, s(heart.x) - percent.width / 2, s(heart.y - 4) - percent.height / 2);
  blendAt(
    data,
    page,
    verdict,
    (page.width - verdict.width) / 2,
    s(verdictBox.top) + (s(verdictBox.height) - verdict.height) / 2,
  );
  return { data, width: page.width, pageHeight: page.height, pages: 1, delay: [0], loop: 0 };
}

/** The ship card as a GIF (one still frame), through the drawn ladder. */
export function renderShipCard(
  avatars: readonly [Buffer | null, Buffer | null],
  info: Ship,
  options: { signal?: AbortSignal; deadline?: number; maxBytes?: number } = {},
): Promise<DrawnResult> {
  return encodeDrawn((scale) => drawShipCard(avatars, info, scale), options);
}
