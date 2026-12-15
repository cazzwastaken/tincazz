import type { DecodeOptions } from '../decode.js';
import { messageFont, quoteFont } from '../fonts.js';
import {
  budgetFrames,
  type FrameBudget,
  type Frames,
  fullBudget,
  sampleFrames,
} from '../frames.js';
import { blendOver, forRowSlices, type Raster, renderTextRaster, yieldToLoop } from '../raster.js';
import {
  clamp,
  ensureTemplateFonts,
  fractalNoise,
  framePhoto,
  label,
  photoDecode,
  resizeRaster,
  seeded,
  svgDoc,
  svgFonts,
  svgRaster,
  tone,
  valueNoise,
} from './draw.js';
import {
  displayMarkup,
  fitName,
  inkBounds,
  inked,
  lineAdvance,
  oneLine,
  trimRaster,
} from './paper.js';

/** Said on a stone with no epitaph given. */
export const defaultEpitaph = 'Gone but not forgotten';

/** The photo's oval on a scene `width` wide: width and height in px. */
export function ripPhotoSize(width: number): { width: number; height: number } {
  const w = Math.max(16, Math.round(width * 0.32));
  return { width: w, height: Math.round(w * 1.2) };
}

/** An animated source makes a scene this share of the rung's width. */
export const ripAnimatedScale = 0.75;

/**
 * Decodes at twice the photo's width (`photoDecode`) with no decode budget: the photo is
 * cover-cropped into an oval of a fixed shape, so the scene's size never follows the source's, and
 * the decode keeps only the frames an animated scene can use.
 */
export function ripDecode(
  maxWidth: number,
  budget: FrameBudget = fullBudget,
  signal?: AbortSignal,
): DecodeOptions {
  const width = Math.round(maxWidth * ripAnimatedScale);
  return photoDecode(
    ripPhotoSize(maxWidth).width,
    maxWidth,
    () => width * ripLayout(width).height,
    budget,
    signal,
  );
}

/** `2019 – 2026`: the year a Discord ID was made (its snowflake time) to the year of `now`. */
export function ripYears(userId: string, now: number): string {
  if (!/^\d{17,20}$/.test(userId)) return '';
  const made = Number((BigInt(userId) >> 22n) + 1420070400000n);
  const from = new Date(made).getUTCFullYear();
  const to = new Date(now).getUTCFullYear();
  return `${Math.min(from, to)} – ${to}`;
}

/** Positions on a scene `width` wide, in px. */
export function ripLayout(width: number) {
  const u = width / 100;
  const stone = { left: 20 * u, top: 9 * u, width: 60 * u, height: 92 * u };
  const photo = ripPhotoSize(width);
  return {
    u,
    height: Math.round(112 * u),
    horizon: 76 * u,
    ground: 92 * u,
    stone,
    rip: { top: stone.top + 8.5 * u, height: 9.5 * u },
    photo: {
      ...photo,
      left: Math.round((width - photo.width) / 2),
      top: Math.round(stone.top + 20.5 * u),
    },
    /** where the name, years and epitaph are cut, centred together, above the grass */
    text: { top: stone.top + 60.5 * u, height: 21.5 * u },
  };
}

function stonePath(s: { left: number; top: number; width: number; height: number }): string {
  const r = s.width / 2;
  const right = s.left + s.width;
  const bottom = s.top + s.height;
  return `M${s.left} ${bottom} L${s.left} ${s.top + r} A${r} ${r * 0.9} 0 0 1 ${right} ${s.top + r} L${right} ${bottom} Z`;
}

/** Sky, moon, stars, hills and ground, behind the stone. */
function sceneSvg(width: number, height: number, layout: ReturnType<typeof ripLayout>): string {
  const { u, horizon, ground } = layout;
  const random = seeded(0x51e);
  const stars = Array.from({ length: 26 }, () => {
    const x = random() * width;
    const y = random() * horizon * 0.8;
    return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${(0.25 * u + random() * 0.35 * u).toFixed(2)}" fill="#fffbe8" opacity="${(0.35 + random() * 0.6).toFixed(2)}"/>`;
  }).join('');
  const hills = `M0 ${horizon} C${25 * u} ${horizon - 9 * u} ${45 * u} ${horizon - 2 * u} ${60 * u} ${horizon - 6 * u} S${88 * u} ${horizon - 10 * u} ${width} ${horizon - 3 * u} L${width} ${height} L0 ${height} Z`;
  const moon = { x: 82 * u, y: 15 * u, r: 7 * u };
  return svgDoc(
    width,
    height,
    `<defs>
      <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#0f1226"/><stop offset="0.55" stop-color="#2b2c50"/><stop offset="1" stop-color="#5b5675"/>
      </linearGradient>
      <linearGradient id="grass" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#2f4a2a"/><stop offset="1" stop-color="#111d10"/>
      </linearGradient>
      <radialGradient id="glow"><stop offset="0" stop-color="#fff6d0" stop-opacity="0.35"/><stop offset="1" stop-color="#fff6d0" stop-opacity="0"/></radialGradient>
      <mask id="crescent"><rect width="${width}" height="${height}" fill="#fff"/><circle cx="${moon.x - moon.r * 0.45}" cy="${moon.y - moon.r * 0.25}" r="${moon.r * 0.9}" fill="#000"/></mask>
      <linearGradient id="fog" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#c9c6dc" stop-opacity="0"/><stop offset="0.5" stop-color="#c9c6dc" stop-opacity="0.22"/><stop offset="1" stop-color="#c9c6dc" stop-opacity="0"/></linearGradient>
    </defs>
    <rect width="${width}" height="${height}" fill="url(#sky)"/>
    ${stars}
    <circle cx="${moon.x}" cy="${moon.y}" r="${moon.r * 3}" fill="url(#glow)"/>
    <circle cx="${moon.x}" cy="${moon.y}" r="${moon.r}" fill="#f3eccb" mask="url(#crescent)"/>
    <path d="${hills}" fill="#1a2233"/>
    <rect y="${horizon - 6 * u}" width="${width}" height="${12 * u}" fill="url(#fog)"/>
    <path d="M0 ${ground} Q${width / 2} ${ground - 3 * u} ${width} ${ground} L${width} ${height} L0 ${height} Z" fill="url(#grass)"/>`,
  );
}

/** Blades of grass and a few flowers in front of the stone's foot, and the photo's bronze ring. */
function foregroundSvg(
  width: number,
  height: number,
  layout: ReturnType<typeof ripLayout>,
): string {
  const { u, stone, photo } = layout;
  const random = seeded(0x9a55);
  const base = stone.top + stone.height;
  const blades: string[] = [];
  const greens = ['#3f6b35', '#2f5628', '#4d7f3f', '#264520', '#5a8c48'];
  for (let k = 0; k < 150; k++) {
    const x = random() * width;
    const near = Math.abs(x - width / 2) < stone.width * 0.62;
    const root =
      (near
        ? base + random() * 4 * u
        : layout.ground + 2 * u + random() * (height - layout.ground)) +
      1.5 * u;
    const tall = (near ? 5 : 3) * u + random() * 5 * u;
    const lean = (random() - 0.5) * 4 * u;
    const w = 0.5 * u + random() * 0.6 * u;
    const color = greens[Math.floor(random() * greens.length)] ?? '#3f6b35';
    blades.push(
      `<path d="M${(x - w).toFixed(1)} ${root.toFixed(1)} Q${(x + lean * 0.3).toFixed(1)} ${(root - tall * 0.6).toFixed(1)} ${(x + lean).toFixed(1)} ${(root - tall).toFixed(1)} Q${(x + lean * 0.2 + w).toFixed(1)} ${(root - tall * 0.5).toFixed(1)} ${(x + w).toFixed(1)} ${root.toFixed(1)} Z" fill="${color}"/>`,
    );
  }
  const flower = (x: number, y: number, color: string) => {
    const petals = [0, 72, 144, 216, 288].map((a) => {
      const r = 1.1 * u;
      const px = x + Math.cos((a * Math.PI) / 180) * r;
      const py = y + Math.sin((a * Math.PI) / 180) * r;
      return `<circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="${(0.9 * u).toFixed(1)}" fill="${color}"/>`;
    });
    return `${petals.join('')}<circle cx="${x}" cy="${y}" r="${(0.6 * u).toFixed(1)}" fill="#f7d04a"/>`;
  };
  const fx = stone.left + stone.width * 0.18;
  const flowers =
    `<path d="M${fx} ${base + 2 * u} L${fx + 1 * u} ${base - 4 * u} M${fx + 3 * u} ${base + 2 * u} L${fx + 3.5 * u} ${base - 2.5 * u}" stroke="#2f5628" stroke-width="${0.5 * u}"/>` +
    flower(fx + 1 * u, base - 4.5 * u, '#d9e2f0') +
    flower(fx + 3.6 * u, base - 2.8 * u, '#c94a5a');
  const ring = Math.max(2, 1.4 * u);
  return svgDoc(
    width,
    height,
    `<defs><linearGradient id="bronze" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#f2d38a"/><stop offset="0.45" stop-color="#9a6a2c"/><stop offset="0.7" stop-color="#e3b765"/><stop offset="1" stop-color="#5c3d16"/>
    </linearGradient></defs>
    <ellipse cx="${photo.left + photo.width / 2}" cy="${photo.top + photo.height / 2}" rx="${photo.width / 2 + ring / 2}" ry="${photo.height / 2 + ring / 2}" fill="none" stroke="url(#bronze)" stroke-width="${ring}"/>
    ${blades.join('')}${flowers}`,
  );
}

/** The stone: a shaded arch with a speckled granite texture and a bevelled rim, as a raster. */
async function stoneRaster(
  width: number,
  height: number,
  layout: ReturnType<typeof ripLayout>,
): Promise<Raster> {
  const { stone, u } = layout;
  const path = stonePath(stone);
  const inset = 2.2 * u;
  const innerPath = stonePath({
    left: stone.left + inset,
    top: stone.top + inset,
    width: stone.width - 2 * inset,
    height: stone.height - inset,
  });
  const shape = await svgRaster(
    svgDoc(
      width,
      height,
      `<defs><linearGradient id="s" x1="0" y1="0" x2="1" y2="0.3">
        <stop offset="0" stop-color="#b5b8bc"/><stop offset="0.55" stop-color="#8e9297"/><stop offset="1" stop-color="#5d6166"/>
      </linearGradient></defs>
      <path d="${path}" fill="url(#s)"/>
      <path d="${innerPath}" fill="none" stroke="#4d5156" stroke-width="${0.7 * u}" opacity="0.8"/>
      <path d="${innerPath}" fill="none" stroke="#d4d7da" stroke-width="${0.35 * u}" opacity="0.6" transform="translate(${0.5 * u} ${0.5 * u})"/>
      <rect x="${stone.left - 4 * u}" y="${stone.top + stone.height - 6 * u}" width="${stone.width + 8 * u}" height="${7 * u}" rx="${u}" fill="#6b6f74"/>
      <rect x="${stone.left - 4 * u}" y="${stone.top + stone.height - 6 * u}" width="${stone.width + 8 * u}" height="${1.2 * u}" rx="${u}" fill="#a6aaae"/>`,
    ),
  );
  const granite = await fractalNoise(width, height, Math.max(4, 9 * u), 4, 0x570e);
  await yieldToLoop();
  const speck = valueNoise(width, height, 1.2, 0x5bec);
  await yieldToLoop();
  const moss = valueNoise(width, height, Math.max(3, 6 * u), 0x3055);
  const bottom = stone.top + stone.height;
  await forRowSlices(width, height, (start, end) => {
    for (let y = start; y < end; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4;
        if ((shape.data[i + 3] ?? 0) === 0) continue;
        const p = y * width + x;
        const s = speck[p] ?? 0.5;
        let m = 0.82 + 0.32 * (granite[p] ?? 0.5);
        if (s > 0.8) m *= 0.78;
        else if (s < 0.12) m *= 1.12;
        // A little moss creeping up from the foot.
        const low = clamp((y - (bottom - 22 * u)) / (22 * u), 0, 1);
        const green = low * clamp(((moss[p] ?? 0) - 0.55) * 3, 0, 1) * 0.55;
        const r = (shape.data[i] ?? 0) * m;
        const g = (shape.data[i + 1] ?? 0) * m;
        const b = (shape.data[i + 2] ?? 0) * m;
        shape.data[i] = clamp(Math.round(r * (1 - green) + 70 * green), 0, 255);
        shape.data[i + 1] = clamp(Math.round(g * (1 - green) + 105 * green), 0, 255);
        shape.data[i + 2] = clamp(Math.round(b * (1 - green) + 50 * green), 0, 255);
      }
    }
  });
  return shape;
}

/** Text cut into the stone: a dark face with a light lower lip. */
function engrave(
  page: Buffer,
  canvas: { width: number; height: number },
  raster: Raster,
  left: number,
  top: number,
) {
  const lip = Math.max(1, Math.round(raster.height / 22));
  const light = inked(raster, '#d9dcdf');
  for (let i = 3; i < light.data.length; i += 4)
    light.data[i] = Math.round((light.data[i] ?? 0) * 0.5);
  blendOver(page, canvas, light, left, top + lip);
  blendOver(page, canvas, inked(raster, '#2a2c2f'), left, top);
}

/**
 * Sanitised text wrapped in `width`, shrunk until it fits `maxHeight` (at least 9 px, then scaled).
 * When a line of it has to wrap, its line breaks give way to one paragraph, and the width narrows
 * as far as the line count allows, so the lines are balanced and none is left with one word.
 */
async function wrapped(
  text: string,
  font: (size: number) => string,
  size: number,
  width: number,
  maxHeight: number,
): Promise<Raster> {
  const flat = text.replace(/\s*\n\s*/g, ' ');
  const paragraphs = text.split('\n').length;
  const render = async (t: string, s: number, w: number) =>
    trimRaster(
      await renderTextRaster(displayMarkup(t, 'white'), {
        font: font(s),
        width: Math.max(1, Math.round(w)),
      }),
    );
  const lines = async (r: Raster, s: number) => Math.ceil(r.height / (await lineAdvance(font(s))));
  const layout = async (s: number) => {
    const kept = await render(text, s, width);
    if (paragraphs === 1 || (await lines(kept, s)) <= paragraphs) return { text, raster: kept };
    return { text: flat, raster: await render(flat, s, width) };
  };
  let current = size;
  let laid = await layout(current);
  while (laid.raster.height > maxHeight && current > 9) {
    current = Math.max(9, Math.floor(current * 0.88));
    laid = await layout(current);
  }
  let best = laid.raster;
  const count = await lines(best, current);
  if (count > 1) {
    let lo = width / 2;
    let hi = width;
    for (let i = 0; i < 6; i++) {
      const mid = (lo + hi) / 2;
      const raster = await render(laid.text, current, mid);
      if ((await lines(raster, current)) === count) {
        best = raster;
        hi = mid;
      } else {
        lo = mid;
      }
    }
  }
  if (best.height <= maxHeight) return best;
  return resizeRaster(best, best.width * (maxHeight / best.height), maxHeight);
}

/** Tops of blocks `heights` tall stacked with `gap` between them, centred in `area`. */
export function stackTops(
  area: { top: number; height: number },
  heights: readonly number[],
  gap: number,
): number[] {
  const total = heights.reduce((sum, h) => sum + h, 0) + gap * Math.max(0, heights.length - 1);
  let top = area.top + Math.max(0, (area.height - total) / 2);
  return heights.map((h) => {
    const at = Math.round(top);
    top += h + gap;
    return at;
  });
}

/**
 * RIP: a night graveyard with a granite headstone; the photo sits in a bronze-rimmed oval under
 * an engraved "R.I.P.", with the name, the years and an epitaph cut below it. Takes sanitised text
 * (any of it may be empty; an empty epitaph gets {@link defaultEpitaph}).
 */
export async function applyRip(
  frames: Frames,
  options: { name: string; years: string; epitaph: string },
  maxWidth: number,
  signal?: AbortSignal,
  budget: FrameBudget = fullBudget,
): Promise<Frames> {
  await ensureTemplateFonts();
  const width = frames.pages > 1 ? Math.round(maxWidth * ripAnimatedScale) : maxWidth;
  const layout = ripLayout(width);
  const height = layout.height;
  const canvas = { width, height };
  const background = (await svgRaster(sceneSvg(width, height, layout))).data;
  blendOver(background, canvas, await stoneRaster(width, height, layout), 0, 0);
  signal?.throwIfAborted();

  const { u, stone } = layout;
  const textWidth = Math.round(stone.width - 10 * u);
  const centre = (r: Raster) => Math.round((width - r.width) / 2);
  const rip = await label(
    'R.I.P.',
    { family: svgFonts.serif, italic: true, fill: '#fff', spacingEm: 0.05 },
    {
      width: textWidth,
      height: layout.rip.height,
    },
  );
  engrave(background, canvas, rip, centre(rip), Math.round(layout.rip.top));
  // The name, the years and the epitaph as one block centred in the text area, so a stone with
  // fewer lines has no empty band, and the epitaph is larger when it is alone.
  const nameStyle = { font: quoteFont, color: 'white', markup: displayMarkup };
  let name = options.name
    ? await fitName(options.name, nameStyle, { size: 6.4 * u, width: textWidth })
    : undefined;
  const years = options.years
    ? await oneLine(options.years, {
        font: messageFont(Math.round(3.4 * u * 1.1)),
        color: 'white',
        maxWidth: textWidth,
      })
    : undefined;
  const gap = 1.6 * u;
  const alone = !name && !years;
  const epitaphText = options.epitaph || defaultEpitaph;
  const epitaphSize = Math.max(9, Math.round((alone ? 4.6 : 3.6) * u));
  const usedBy = (n: Raster | undefined) =>
    (n ? n.height + gap : 0) + (years ? years.height + gap : 0);
  // The epitaph's starting size, never larger than the name.
  let epitaphStart = epitaphSize;
  if (name && options.name) {
    // A long epitaph keeps its size: a wrapped name then goes back to one line, and the epitaph
    // is never set larger than that line.
    const natural = await wrapped(epitaphText, quoteFont, epitaphSize, textWidth, Infinity);
    if (usedBy(name) + natural.height > layout.text.height) {
      const nameSize = 6.4 * u;
      const line = await oneLine(options.name, {
        ...nameStyle,
        font: quoteFont(Math.round(nameSize)),
        maxWidth: Number.POSITIVE_INFINITY,
      });
      const scale = Math.min(1, textWidth / line.width);
      if (line.height * scale < name.height) {
        name = await resizeRaster(line, line.width * scale, Math.max(1, line.height * scale));
        epitaphStart = Math.max(9, Math.min(epitaphSize, Math.floor(nameSize * scale)));
      }
    }
  }
  const used = usedBy(name);
  const epitaph = inkBounds(
    await wrapped(
      epitaphText,
      quoteFont,
      epitaphStart,
      textWidth,
      Math.round(Math.max(3.6 * u, layout.text.height - used)),
    ),
  );
  const blocks = [name, years, epitaph].filter((r): r is Raster => r !== undefined);
  const tops = stackTops(
    layout.text,
    blocks.map((r) => r.height),
    gap,
  );
  blocks.forEach((raster, i) => {
    engrave(background, canvas, raster, centre(raster), tops[i] ?? 0);
  });
  const overlay = await svgRaster(foregroundSvg(width, height, layout));
  signal?.throwIfAborted();

  const box = layout.photo;
  const rx = box.width / 2;
  const ry = box.height / 2;
  return framePhoto(sampleFrames(frames, budgetFrames(width * height, budget)), canvas, {
    background,
    overlay,
    box,
    signal,
    prepare: (page) => tone(page, 0.65, 0.3),
    // The photo inside the oval only, with a one pixel soft edge; transparent parts show stone.
    draw: (page, photo) => {
      for (let y = 0; y < box.height; y++) {
        const dy = (y + 0.5 - ry) / ry;
        for (let x = 0; x < box.width; x++) {
          const dx = (x + 0.5 - rx) / rx;
          const edge = (1 - Math.sqrt(dx * dx + dy * dy)) * Math.min(rx, ry);
          if (edge <= 0) continue;
          const coverage = Math.min(1, edge);
          const s = (y * box.width + x) * 4;
          const d = ((box.top + y) * width + box.left + x) * 4;
          const a = ((photo[s + 3] ?? 0) / 255) * coverage;
          for (let c = 0; c < 3; c++) {
            page[d + c] = Math.round((photo[s + c] ?? 0) * a + (page[d + c] ?? 0) * (1 - a));
          }
        }
      }
    },
  });
}
