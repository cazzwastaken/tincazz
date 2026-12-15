import sharp from 'sharp';
import { avatarDisc, type Frames, type Raster, rawInput, renderPages } from '../imaging/index.js';
import { graphemes } from '../ui/names.js';
import { frameTime } from './anim.js';
import { blendAt, fittedLabel, label, scaled, svgDocument, svgRaster } from './draw.js';

/**
 * The stage the actions play on: two avatars (the actor on the left, the target on the right) as
 * ringed discs that move, squash and turn, with SVG props behind and in front of them and text
 * that pops. An action is a declarative `ActionScene`; `drawScene` turns one into frames.
 */

/** The scene in its own units; it is drawn at `scale` times this many pixels. */
export const stage = {
  width: 360,
  height: 220,
  /** avatar diameter */
  avatar: 104,
  /** white ring around each avatar */
  ring: 4,
  /** where the shadows sit */
  ground: 192,
  actor: { x: 100, y: 122 },
  target: { x: 260, y: 122 },
  /**
   * Name tags sit under the avatars' home positions (not where an avatar moves, so two tags never
   * overlap however close the avatars get): centre line, widest, sizes, longest name in graphemes.
   */
  nameY: 205,
  nameWidth: 150,
  nameSizes: [15, 13, 11],
  nameGraphemes: 18,
  /** popped words stay this far inside the edges */
  margin: 4,
} as const;

/** Where and how an avatar is drawn: centre, squash (`sx`, `sy`) and turn in degrees clockwise. */
export interface Pose {
  x: number;
  y: number;
  sx?: number;
  sy?: number;
  rot?: number;
}

/** A word that pops in an action (drawn once, then scaled per frame). */
export interface LabelSpec {
  text: string;
  size: number;
  fill: string;
  outline: string;
}

/** Where a label is in a frame: its centre and scale (0 or missing hides it). */
export interface LabelPose {
  x: number;
  y: number;
  scale?: number;
}

/** Everything in one frame. SVG fragments are in scene units. */
export interface FrameState {
  actor: Pose;
  target: Pose;
  back?: string;
  front?: string;
  /** one entry per `ActionScene.labels`, `null` to hide it */
  labels?: readonly (LabelPose | null)[];
  /** draw the target over the actor (default: the actor is on top) */
  targetOnTop?: boolean;
}

export interface ActionScene {
  frames: number;
  /** milliseconds per frame */
  delay: number;
  /** top and bottom of the background gradient */
  background: readonly [string, string];
  labels?: readonly LabelSpec[];
  /** the frame at loop time `t` in [0, 1) */
  frame(t: number): FrameState;
}

/** A pose squashed by `sy` with its bottom kept on the same line (a squish from above). */
export function squashed(pose: Pose, sy: number, sx = 1 + (1 - sy) * 0.6): Pose {
  return { ...pose, sy, sx, y: pose.y + (stage.avatar / 2) * (1 - sy) };
}

/** The background: a soft vertical gradient with a light floor. */
function backgroundSvg(colors: readonly [string, string]): string {
  const { width, height, ground } = stage;
  return `<defs><linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
  <stop offset="0" stop-color="${colors[0]}"/><stop offset="1" stop-color="${colors[1]}"/>
</linearGradient><radialGradient id="glow" cx="0.5" cy="0.45" r="0.6">
  <stop offset="0" stop-color="#ffffff" stop-opacity="0.18"/><stop offset="1" stop-color="#ffffff" stop-opacity="0"/>
</radialGradient></defs>
<rect width="${width}" height="${height}" fill="url(#bg)"/>
<rect width="${width}" height="${height}" fill="url(#glow)"/>
<rect y="${ground}" width="${width}" height="${height - ground}" fill="#000000" opacity="0.12"/>`;
}

/** Soft shadows under the two avatars, smaller the higher they are. */
function shadowsSvg(state: FrameState): string {
  return [state.actor, state.target]
    .map((pose) => {
      const lift = Math.max(0, stage.actor.y - pose.y);
      const k = Math.max(0.4, 1 - lift / 80);
      const rx = (stage.avatar / 2) * 0.8 * (pose.sx ?? 1) * k;
      return `<ellipse cx="${pose.x.toFixed(1)}" cy="${stage.ground}" rx="${rx.toFixed(1)}" ry="${(7 * k).toFixed(1)}" fill="#000000" opacity="${(0.22 * k).toFixed(2)}"/>`;
    })
    .join('');
}

/** An avatar disc with its white ring, as one raster of `(avatar + 2 ring) * scale` pixels. */
async function token(avatar: Buffer | null, scale: number): Promise<Raster> {
  const outer = Math.round((stage.avatar + 2 * stage.ring) * scale);
  const inner = Math.round(stage.avatar * scale);
  const ring = await svgRaster(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${outer}" height="${outer}"><circle cx="${outer / 2}" cy="${outer / 2}" r="${outer / 2}" fill="#ffffff"/></svg>`,
  );
  const disc = await avatarDisc(avatar, inner);
  blendAt(
    ring.data,
    { width: outer, height: outer },
    disc,
    (outer - inner) / 2,
    (outer - inner) / 2,
  );
  return ring;
}

/** A token squashed and turned. Results are cached by their rounded transform. */
function transformer(base: Raster) {
  const cache = new Map<string, Promise<Raster>>();
  return (pose: Pose): Promise<Raster> => {
    const sx = Math.round((pose.sx ?? 1) * 50) / 50;
    const sy = Math.round((pose.sy ?? 1) * 50) / 50;
    const rot = Math.round(pose.rot ?? 0);
    const key = `${sx}:${sy}:${rot}`;
    let found = cache.get(key);
    if (!found) {
      found = (async () => {
        const squash = await scaled(base, sx, sy);
        if (rot === 0) return squash;
        // Separate calls: sharp would rotate before resizing in one pipeline.
        const { data, info } = await sharp(squash.data, rawInput(squash.width, squash.height))
          .rotate(rot, { background: { r: 0, g: 0, b: 0, alpha: 0 } })
          .raw()
          .toBuffer({ resolveWithObject: true });
        return { data, width: info.width, height: info.height };
      })();
      cache.set(key, found);
    }
    return found;
  };
}

/** A name tag under an avatar: small white text with a dark outline, on one line. */
function nameTag(name: string, scale: number): Promise<Raster> {
  const parts = graphemes(name);
  const shown =
    parts.length > stage.nameGraphemes
      ? `${parts
          .slice(0, stage.nameGraphemes - 1)
          .join('')
          .trimEnd()}…`
      : name;
  return fittedLabel(
    shown,
    stage.nameSizes.map((size) => Math.max(1, Math.round(size * scale))),
    {
      width: Math.round(stage.nameWidth * scale),
      height: Math.round(stage.nameSizes[0] * 1.6 * scale),
    },
    { fill: '#ffffff', outline: '#2a1a3a', stroke: Math.max(1, Math.round(2 * scale)) },
    true,
  );
}

/** Where a raster `size` wide is placed so its centre is as near `at` as the margins allow. */
function inside(at: number, size: number, page: number, margin: number): number {
  return Math.min(Math.max(at - size / 2, margin), Math.max(margin, page - margin - size));
}

/**
 * Draws every frame of `scene` with the two avatars (actor, target) at `scale`, and their names
 * (already checked against the fonts; `null` draws none) on tags under them.
 */
export async function drawScene(
  scene: ActionScene,
  avatars: readonly [Buffer | null, Buffer | null],
  scale = 1,
  signal?: AbortSignal,
  names: readonly [string | null, string | null] = [null, null],
): Promise<Frames> {
  const width = Math.round(stage.width * scale);
  const height = Math.round(stage.height * scale);
  const page = { width, height };
  const svg = (body: string) =>
    svgRaster(svgDocument(width, height, stage.width, stage.height, body));
  const same = avatars[0] === avatars[1];
  const [background, actorToken, targetToken, labels, tags] = await Promise.all([
    svg(backgroundSvg(scene.background)),
    token(avatars[0], scale),
    same ? Promise.resolve(null) : token(avatars[1], scale),
    Promise.all(
      (scene.labels ?? []).map((spec) =>
        label(spec.text, {
          size: Math.round(spec.size * scale),
          width: width,
          fill: spec.fill,
          outline: spec.outline,
        }),
      ),
    ),
    Promise.all(names.map((name) => (name ? nameTag(name, scale) : null))),
  ]);
  signal?.throwIfAborted();
  const actorAt = transformer(actorToken);
  const targetAt = targetToken ? transformer(targetToken) : actorAt;
  const labelCache = labels.map(() => new Map<number, Promise<Raster>>());
  const labelAt = (index: number, k: number) => {
    const cache = labelCache[index] as Map<number, Promise<Raster>>;
    const key = Math.round(k * 40) / 40;
    let found = cache.get(key);
    if (!found) {
      found = scaled(labels[index] as Raster, key);
      cache.set(key, found);
    }
    return found;
  };

  const data = await renderPages({ width, pageHeight: height }, scene.frames, signal, async (i) => {
    const state = scene.frame(frameTime(i, scene.frames));
    const out = Buffer.from(background.data);
    const back = await svg(shadowsSvg(state) + (state.back ?? ''));
    blendAt(out, page, back, 0, 0);
    const actor = { raster: await actorAt(state.actor), pose: state.actor };
    const target = { raster: await targetAt(state.target), pose: state.target };
    for (const { raster, pose } of state.targetOnTop ? [actor, target] : [target, actor]) {
      blendAt(
        out,
        page,
        raster,
        pose.x * scale - raster.width / 2,
        pose.y * scale - raster.height / 2,
      );
    }
    if (state.front) blendAt(out, page, await svg(state.front), 0, 0);
    const margin = stage.margin * scale;
    for (const [tag, home] of [
      [tags[0], stage.actor],
      [tags[1], stage.target],
    ] as const) {
      if (!tag) continue;
      blendAt(
        out,
        page,
        tag,
        inside(home.x * scale, tag.width, width, margin),
        stage.nameY * scale - tag.height / 2,
      );
    }
    for (const [index, at] of (state.labels ?? []).entries()) {
      const k = at?.scale ?? 1;
      // A word smaller than a third of its size is unreadable: it pops in from there.
      if (!at || k < 0.3 || index >= labels.length) continue;
      const raster = await labelAt(index, k);
      blendAt(
        out,
        page,
        raster,
        inside(at.x * scale, raster.width, width, margin),
        inside(at.y * scale, raster.height, height, margin),
      );
    }
    return out;
  });
  return {
    data,
    width,
    pageHeight: height,
    pages: scene.frames,
    delay: Array.from({ length: scene.frames }, () => scene.delay),
    loop: 0,
  };
}
