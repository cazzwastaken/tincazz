import { captionFontFile } from '../fonts.js';
import {
  budgetFrames,
  type FrameBudget,
  type Frames,
  fullBudget,
  sampleFrames,
} from '../frames.js';
import { blendOver, forRowSlices, type Raster, renderPages, renderTextRaster } from '../raster.js';
import {
  clamp,
  coverPage,
  ensureTemplateFonts,
  svgDoc,
  svgFonts,
  svgRaster,
  valueNoise,
} from './draw.js';
import { displayFont, displayMarkup, inked, trimRaster } from './paper.js';

/** Width of the 4:3 screen on a scene `width` wide. */
export function tvScreenWidth(width: number): number {
  return Math.max(16, Math.round(width * 0.48));
}

/** Positions on a scene `width` wide, in px. */
export function tvLayout(width: number) {
  const u = width / 100;
  const screenWidth = tvScreenWidth(width);
  const screen = {
    left: Math.round(16 * u),
    top: Math.round(20 * u),
    width: screenWidth,
    height: Math.round((screenWidth * 3) / 4),
  };
  return {
    u,
    height: Math.round(76 * u),
    body: { left: 8 * u, top: 11 * u, width: 84 * u, height: 55 * u },
    bezel: {
      left: 12.5 * u,
      top: 16.5 * u,
      width: screen.width + 7 * u,
      height: screen.height + 7 * u,
    },
    screen,
  };
}

/**
 * Where each screen pixel reads its source from after the tube's bulge (or -1 off the picture),
 * and how much the corners darken.
 */
export function tvBarrel(
  width: number,
  height: number,
): { source: Int32Array; light: Float32Array } {
  const source = new Int32Array(width * height);
  const light = new Float32Array(width * height);
  const k = 0.11;
  for (let y = 0; y < height; y++) {
    const ny = (2 * (y + 0.5)) / height - 1;
    for (let x = 0; x < width; x++) {
      const nx = (2 * (x + 0.5)) / width - 1;
      const r2 = nx * nx + ny * ny;
      const f = 1 + k * r2;
      const sx = Math.floor((((nx * f) / (1 + k)) * 0.5 + 0.5) * width);
      const sy = Math.floor((((ny * f) / (1 + k)) * 0.5 + 0.5) * height);
      const p = y * width + x;
      source[p] = sx >= 0 && sx < width && sy >= 0 && sy < height ? sy * width + sx : -1;
      light[p] = clamp(1.12 - 0.42 * r2, 0, 1.2);
    }
  }
  return { source, light };
}

function cabinetSvg(width: number, height: number, layout: ReturnType<typeof tvLayout>): string {
  const { u, body, bezel, screen } = layout;
  const panel = { left: bezel.left + bezel.width + 3 * u, right: body.left + body.width - 4 * u };
  const knobX = (panel.left + panel.right) / 2;
  const knob = (cy: number) =>
    `<circle cx="${knobX}" cy="${cy}" r="${5 * u}" fill="#1a1410"/>` +
    `<circle cx="${knobX}" cy="${cy}" r="${4.2 * u}" fill="url(#knob)"/>` +
    `<rect x="${knobX - 0.5 * u}" y="${cy - 4 * u}" width="${u}" height="${3 * u}" rx="${0.4 * u}" fill="#e9e2d0"/>` +
    [0, 1, 2, 3, 4, 5, 6, 7]
      .map((t) => {
        const a = (t * Math.PI) / 4;
        return `<circle cx="${(knobX + Math.cos(a) * 6.2 * u).toFixed(1)}" cy="${(cy + Math.sin(a) * 6.2 * u).toFixed(1)}" r="${(0.35 * u).toFixed(1)}" fill="#e7d6b0" opacity="0.7"/>`;
      })
      .join('');
  const grille = Array.from({ length: 7 }, (_, i) => {
    const y = body.top + 34 * u + i * 2.4 * u;
    return `<rect x="${panel.left}" y="${y}" width="${panel.right - panel.left}" height="${1.1 * u}" rx="${0.5 * u}" fill="#1b130c"/>`;
  }).join('');
  const domeX = body.left + body.width / 2;
  return svgDoc(
    width,
    height,
    `<defs>
      <linearGradient id="wall" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#3a2f3f"/><stop offset="1" stop-color="#1f1922"/></linearGradient>
      <linearGradient id="wood" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#9a6234"/><stop offset="1" stop-color="#5a3419"/></linearGradient>
      <linearGradient id="bezel" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#4a4744"/><stop offset="1" stop-color="#151413"/></linearGradient>
      <radialGradient id="knob" cx="0.35" cy="0.3" r="0.8"><stop offset="0" stop-color="#d8cfbd"/><stop offset="0.5" stop-color="#8c8170"/><stop offset="1" stop-color="#3b342b"/></radialGradient>
      <radialGradient id="dome" cx="0.4" cy="0.3" r="0.8"><stop offset="0" stop-color="#7a7672"/><stop offset="1" stop-color="#1e1c1a"/></radialGradient>
      <filter id="soft" x="-10%" y="-10%" width="120%" height="140%"><feGaussianBlur stdDeviation="${(1.6 * u).toFixed(1)}"/></filter>
    </defs>
    <rect width="${width}" height="${height}" fill="url(#wall)"/>
    <ellipse cx="${width / 2}" cy="${body.top + body.height + 6 * u}" rx="${body.width * 0.55}" ry="${3 * u}" fill="#000" opacity="0.5" filter="url(#soft)"/>
    <path d="M${domeX} ${body.top - 2 * u} L${domeX - 22 * u} ${-2 * u}" stroke="#bdbab4" stroke-width="${0.9 * u}" stroke-linecap="round"/>
    <path d="M${domeX} ${body.top - 2 * u} L${domeX + 20 * u} ${-1 * u}" stroke="#bdbab4" stroke-width="${0.9 * u}" stroke-linecap="round"/>
    <ellipse cx="${domeX}" cy="${body.top}" rx="${6 * u}" ry="${3.2 * u}" fill="url(#dome)"/>
    <path d="M${body.left + 10 * u} ${body.top + body.height - u} l${-3 * u} ${9 * u} M${body.left + body.width - 10 * u} ${body.top + body.height - u} l${3 * u} ${9 * u}" stroke="#2a1a0e" stroke-width="${2 * u}" stroke-linecap="round"/>
    <rect x="${body.left}" y="${body.top}" width="${body.width}" height="${body.height}" rx="${4 * u}" fill="url(#wood)"/>
    <rect x="${body.left + 1.2 * u}" y="${body.top + 1.2 * u}" width="${body.width - 2.4 * u}" height="${body.height - 2.4 * u}" rx="${3 * u}" fill="none" stroke="#c48a52" stroke-width="${0.5 * u}" opacity="0.5"/>
    <rect x="${bezel.left}" y="${bezel.top}" width="${bezel.width}" height="${bezel.height}" rx="${4.5 * u}" fill="url(#bezel)"/>
    <rect x="${screen.left - 0.6 * u}" y="${screen.top - 0.6 * u}" width="${screen.width + 1.2 * u}" height="${screen.height + 1.2 * u}" rx="${4 * u}" fill="#050605"/>
    ${knob(body.top + 12 * u)}${knob(body.top + 25 * u)}
    ${grille}`,
  );
}

/** The cabinet's wood grain: streaks along the body, applied where the body is drawn. */
async function woodGrain(
  page: Buffer,
  width: number,
  height: number,
  body: { left: number; top: number; width: number; height: number },
): Promise<void> {
  const warp = valueNoise(width, height, Math.max(4, width / 14), 0x700d);
  await forRowSlices(width, height, (start, end) => {
    for (
      let y = Math.max(start, Math.floor(body.top));
      y < Math.min(end, body.top + body.height);
      y++
    ) {
      for (
        let x = Math.max(0, Math.floor(body.left));
        x < Math.min(width, body.left + body.width);
        x++
      ) {
        const i = (y * width + x) * 4;
        const r = page[i] ?? 0;
        const g = page[i + 1] ?? 0;
        // Only the wood: brown pixels, not the bezel, knobs or grille.
        if (!(r > g + 25 && r > 70)) continue;
        const w = warp[y * width + x] ?? 0.5;
        const m = 0.94 + 0.07 * Math.sin((y + w * 12) * 0.7 + Math.sin(x * 0.012) * 0.8);
        for (let c = 0; c < 3; c++) page[i + c] = clamp(Math.round((page[i + c] ?? 0) * m), 0, 255);
      }
    }
  });
}

/** On-screen display: a green "PLAY" and channel, and the caption as a yellow subtitle. */
async function osd(
  width: number,
  height: number,
  layout: ReturnType<typeof tvLayout>,
  caption: string,
): Promise<Raster> {
  const { u, screen } = layout;
  const size = Math.max(9, Math.round(3.6 * u));
  const x0 = screen.left + 3.5 * u;
  const y0 = screen.top + 3.5 * u + size * 0.8;
  const tri = `${x0},${y0 - size * 0.72} ${x0 + size * 0.62},${y0 - size * 0.36} ${x0},${y0}`;
  const shadow = Math.max(1, Math.round(size * 0.1));
  const text = (dx: number) =>
    `<polygon points="${tri}" transform="translate(${dx} ${dx})"/>` +
    `<text x="${x0 + size * 0.9 + dx}" y="${y0 + dx}" font-family="${svgFonts.display}" font-weight="900" font-size="${size}" letter-spacing="${size * 0.06}">PLAY</text>` +
    `<text x="${screen.left + screen.width - 3.5 * u + dx}" y="${y0 + dx}" text-anchor="end" font-family="${svgFonts.display}" font-weight="900" font-size="${size}" letter-spacing="${size * 0.06}">CH 03</text>`;
  const reflection = `<defs><linearGradient id="glass" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fff" stop-opacity="0.22"/><stop offset="0.35" stop-color="#fff" stop-opacity="0.05"/><stop offset="0.36" stop-color="#fff" stop-opacity="0"/></linearGradient></defs>
    <rect x="${screen.left}" y="${screen.top}" width="${screen.width}" height="${screen.height}" rx="${3.5 * u}" fill="url(#glass)"/>`;
  const raster = await svgRaster(
    svgDoc(
      width,
      height,
      `${reflection}<g fill="#000" opacity="0.6">${text(shadow)}</g><g fill="#8dff7f">${text(0)}</g>`,
    ),
  );
  if (caption) {
    const sub = trimRaster(
      await renderTextRaster(displayMarkup(caption, 'white'), {
        font: displayFont(Math.max(9, Math.round(4 * u))),
        fontfile: captionFontFile,
        width: Math.round(screen.width - 8 * u),
      }),
    );
    const left = screen.left + Math.round((screen.width - sub.width) / 2);
    const top = screen.top + screen.height - Math.round(4 * u) - sub.height;
    const page = { width, height };
    blendOver(raster.data, page, inked(sub, '#000000'), left + shadow, top + shadow);
    blendOver(raster.data, page, inked(sub, '#fff35c'), left, top);
  }
  return raster;
}

/**
 * TV: the picture on a bulging, scanlined CRT screen in a wooden 70s set with knobs and rabbit
 * ears; the caption (sanitised, may be empty) plays as a subtitle.
 */
export async function applyTv(
  source: Frames,
  caption: string,
  maxWidth: number,
  signal?: AbortSignal,
  budget: FrameBudget = fullBudget,
): Promise<Frames> {
  await ensureTemplateFonts();
  const width = source.pages > 1 ? Math.round(maxWidth * 0.75) : maxWidth;
  const layout = tvLayout(width);
  const height = layout.height;
  const canvas = { width, height };
  const { screen, u } = layout;
  const background = (await svgRaster(cabinetSvg(width, height, layout))).data;
  await woodGrain(background, width, height, layout.body);
  const overlay = await osd(width, height, layout, caption);
  const barrel = tvBarrel(screen.width, screen.height);
  // Rounded screen corners.
  const corner = 3.5 * u;
  const inside = (x: number, y: number) => {
    const dx = Math.max(0, corner - x, x - (screen.width - 1 - corner));
    const dy = Math.max(0, corner - y, y - (screen.height - 1 - corner));
    return dx * dx + dy * dy <= corner * corner;
  };
  signal?.throwIfAborted();

  const frames = sampleFrames(source, budgetFrames(width * height, budget));
  const data = await renderPages({ width, pageHeight: height }, frames.pages, signal, async (k) => {
    const photo = await coverPage(frames, k, screen.width, screen.height);
    const out = Buffer.from(background);
    for (let y = 0; y < screen.height; y++) {
      // Every third row is a dark scanline.
      const scan = y % 3 === 2 ? 0.7 : 1;
      for (let x = 0; x < screen.width; x++) {
        if (!inside(x, y)) continue;
        const p = y * screen.width + x;
        const s = barrel.source[p] ?? -1;
        const d = ((screen.top + y) * width + screen.left + x) * 4;
        if (s < 0) {
          out[d] = 6;
          out[d + 1] = 8;
          out[d + 2] = 6;
          continue;
        }
        const light = (barrel.light[p] ?? 1) * scan;
        const sx = s % screen.width;
        const right = s - sx + Math.min(screen.width - 1, sx + 1);
        const a = (photo[s * 4 + 3] ?? 0) / 255;
        // A faint colour fringe, the phosphor glow lifting the darks, and the tube's light.
        const r = (photo[right * 4] ?? 0) * a;
        const g = (photo[s * 4 + 1] ?? 0) * a;
        const b = (photo[s * 4 + 2] ?? 0) * a;
        out[d] = clamp(Math.round((r * 0.92 + 14) * light), 0, 255);
        out[d + 1] = clamp(Math.round((g * 0.95 + 16) * light), 0, 255);
        out[d + 2] = clamp(Math.round((b * 0.9 + 18) * light), 0, 255);
      }
    }
    blendOver(out, canvas, overlay, 0, 0);
    return out;
  });
  return { ...frames, data, width, pageHeight: height, delay: [...frames.delay] };
}
