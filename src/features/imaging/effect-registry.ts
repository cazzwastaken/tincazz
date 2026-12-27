import { hue, posterize, rainbow } from './colour-effects.js';
import type { EffectParam, EffectValue, ParamValue } from './effect-params.js';
import { choiceSeparator, resolveParamValue } from './effect-params.js';
import {
  blur,
  circle,
  deepfry,
  freeze,
  greyscale,
  invert,
  jpeg,
  mirrorColumns,
  mirrorRows,
  pixelate,
  reverse,
  shake,
  slow,
  speed,
  spin,
  uncaption,
} from './effects.js';
import { fewFramesMessage, ImagingError, messages } from './errors.js';
import { dither, glitch, sharpen, vignette } from './filter-effects.js';
import { type FrameBudget, type Frames, fullBudget } from './frames.js';
import { magik } from './magik.js';
import { bounce, fade, slide, zoom } from './motion-effects.js';
import { boom, boomScene, overlaySourceFrames } from './overlay-effects.js';
import { hflip, rotate, rotatedPagePixels, squish, stretch, tile, vflip } from './shape-effects.js';
import { boomerang, boomerangSourceFrames, jumble } from './timing-effects.js';
import { tint } from './tint.js';
import { bulge, explode, implode, ripple, swirl, warpStrength, wave } from './warps.js';

/** Effect groups, in the order they are listed; the label is shown next to each effect's name. */
export const effectFamilies = {
  filter: 'Filter',
  mirror: 'Mirror',
  colour: 'Colour',
  shape: 'Shape',
  warp: 'Warp',
  motion: 'Motion',
  overlay: 'Overlay',
  timing: 'GIF timing',
} as const;

export type EffectFamily = keyof typeof effectFamilies;

/** One effect, as declared in the registry with `defineEffect`. */
export interface EffectSpec<P extends EffectParam | undefined> {
  /** the name shown in `/effect`'s autocomplete (100 characters at most) */
  label: string;
  /** one player-facing line */
  description: string;
  family: EffectFamily;
  /** only changes an animation (timing): a still image is refused with `messages.notAnimated` */
  needsAnimation?: boolean;
  /**
   * The fewest frames an animation needs for the effect to show (more than 2, with
   * `needsAnimation`); a shorter one is refused with `fewFramesMessage`.
   */
  minFrames?: number;
  /**
   * Every output frame comes from its own source frame alone, at one size for all, with the delays
   * and loop kept (no motion, retiming, reordering or reading one frame for all), so dropping
   * frames before it gives the same bytes as after: the decode keeps only the frames the budget
   * allows (`decodeCap` in `render.ts`) and it only works on those. Default false; the
   * frame-wise test in `test/imaging-render-frame-wise.test.ts` checks every effect that sets it.
   */
  frameWise?: boolean;
  /**
   * Whether the decoder enlarges a small source to the usual working width (default true). Effects
   * that only retime or crop keep the source's own size, like a plain conversion.
   */
  upscales?: boolean;
  /**
   * How the size ladder samples an animation for it when the encode budget keeps fewer frames than
   * the source has (`decodeCap` in `render.ts`): `frames` maps the output frames that fit to the
   * source frames it takes (default the same; `boomerang` shows most of them twice), and `stops`
   * samples it as an animation that stops, ending on its last frame (`freeze` makes it stop,
   * `boomerang` turns on it).
   */
  sampling?: EffectSampling;
  /**
   * The pixels of one output page for a source page of `width` x `pageHeight`, for an effect whose
   * pages change size with its value (`rotate`), so the size ladder keeps only the frames that fit
   * the encode budget at that size (`decodeCap` in `render.ts`). Default: the source page's.
   */
  outputPage?: (
    width: number,
    pageHeight: number,
    context: { value: ParamValue<P>; maxWidth: number },
  ) => number;
  /** an optional value the player can give, such as a colour; missing, the default is used */
  param?: P;
  /** The effect itself: the value is the parsed parameter or its default. */
  apply: (frames: Frames, context: EffectContext<ParamValue<P>>) => Frames | Promise<Frames>;
}

/** See `EffectSpec.sampling`. */
export interface EffectSampling {
  frames?: (fit: number) => number;
  stops?: boolean;
}

/** What an effect's `apply` gets besides the frames. */
export interface EffectContext<V> {
  /** the parsed parameter, or its default */
  value: V;
  /** checked between pages */
  signal: AbortSignal | undefined;
  /**
   * The widest the output may be: the size ladder rung's width (the source is at most that wide).
   * An effect that changes the shape (`rotate`) may grow up to it; most keep the source's width.
   */
  maxWidth: number;
  /**
   * The frames the output may have (`budgetFrames`): an effect that makes frames of its own (a
   * still set moving, a pose warp, a short animation repeated) or keeps only some makes no more,
   * so the encode keeps every frame it drew and a narrower ladder rung never draws more frames.
   */
  budget: FrameBudget;
}

/** A registry entry: the declared metadata, with `apply` taking any (already parsed) value. */
export interface EffectDefinition {
  readonly label: string;
  readonly description: string;
  readonly family: EffectFamily;
  readonly needsAnimation: boolean;
  readonly minFrames: number;
  readonly frameWise: boolean;
  readonly upscales: boolean;
  readonly sampling: EffectSampling;
  readonly outputPage: (
    width: number,
    pageHeight: number,
    value: EffectValue | undefined,
    maxWidth: number,
  ) => number;
  readonly param: EffectParam | undefined;
  readonly apply: (
    frames: Frames,
    value: EffectValue | undefined,
    context: Omit<EffectContext<unknown>, 'value'>,
  ) => Promise<Frames>;
}

/**
 * Declares an effect. The implementation can live in any file (it only needs `Frames` and the
 * helpers in `effect-kit.ts`); its `apply` gets the parameter's value typed by `param`'s kind.
 */
export function defineEffect<P extends EffectParam | undefined = undefined>(
  spec: EffectSpec<P>,
): EffectDefinition {
  const param = spec.param as P;
  return {
    label: spec.label,
    description: spec.description,
    family: spec.family,
    needsAnimation: spec.needsAnimation ?? false,
    minFrames: spec.minFrames ?? (spec.needsAnimation ? 2 : 1),
    frameWise: spec.frameWise ?? false,
    upscales: spec.upscales ?? true,
    sampling: spec.sampling ?? {},
    outputPage: (width, pageHeight, value, maxWidth) =>
      spec.outputPage
        ? spec.outputPage(width, pageHeight, {
            value: resolveParamValue(param, value),
            maxWidth: Math.max(width, maxWidth),
          })
        : width * pageHeight,
    param,
    apply: async (frames, value, context) =>
      spec.apply(frames, { ...context, value: resolveParamValue(param, value) }),
  };
}

/** How hard a warp pulls, 1-10 (see `warps.ts` for what each warp does with it). */
const strength = { kind: 'integer', name: 'strength', ...warpStrength } as const;

// Every `/effect` (also `?effect <name>`, and each name is its own prefix alias and help alias).
// One entry per effect, grouped by family; the order here is the order of every list. Names are
// lower-case words that are no other command's name or alias.
const registry = {
  // filter
  deepfry: defineEffect({
    label: 'Deep fry',
    description: 'Crank the colours and fry it to a crispy JPEG.',
    family: 'filter',
    frameWise: true,
    apply: (frames, { signal }) => deepfry(frames, signal),
  }),
  jpeg: defineEffect({
    label: 'JPEG',
    description: 'Crush it through a very low quality JPEG.',
    family: 'filter',
    frameWise: true,
    apply: (frames, { signal }) => jpeg(frames, signal),
  }),
  pixelate: defineEffect({
    label: 'Pixelate',
    description: 'Turn it into big chunky pixels.',
    family: 'filter',
    frameWise: true,
    param: {
      kind: 'integer',
      name: 'blocks',
      min: 4,
      max: 128,
      default: 32,
      suggestions: [8, 16, 32, 64],
    },
    apply: (frames, { value, signal }) => pixelate(frames, value, signal),
  }),
  blur: defineEffect({
    label: 'Blur',
    description: 'Blur it.',
    family: 'filter',
    frameWise: true,
    param: {
      kind: 'integer',
      name: 'strength',
      min: 1,
      max: 10,
      default: 4,
      suggestions: [1, 4, 10],
    },
    apply: (frames, { value, signal }) => blur(frames, value, signal),
  }),
  sharpen: defineEffect({
    label: 'Sharpen',
    description: 'Sharpen the edges and details.',
    family: 'filter',
    frameWise: true,
    apply: (frames, { signal }) => sharpen(frames, signal),
  }),
  vignette: defineEffect({
    label: 'Vignette',
    description: 'Darken the edges and corners.',
    family: 'filter',
    frameWise: true,
    apply: (frames, { signal }) => vignette(frames, signal),
  }),
  dither: defineEffect({
    label: 'Dither',
    description: 'Retro ordered dithering in a few colours.',
    family: 'filter',
    frameWise: true,
    param: { kind: 'integer', name: 'levels', min: 2, max: 6, default: 2 },
    apply: (frames, { value, signal }) => dither(frames, value, signal),
  }),
  glitch: defineEffect({
    label: 'Glitch',
    description: 'Tear it up with flickering digital glitches.',
    family: 'filter',
    apply: (frames, { signal, budget }) => glitch(frames, signal, budget),
  }),

  // mirror
  haah: defineEffect({
    label: 'Haah (mirror left)',
    description: 'Mirror the left half onto the right.',
    family: 'mirror',
    frameWise: true,
    apply: (frames, { signal }) => mirrorColumns(frames, true, signal),
  }),
  waaw: defineEffect({
    label: 'Waaw (mirror right)',
    description: 'Mirror the right half onto the left.',
    family: 'mirror',
    frameWise: true,
    apply: (frames, { signal }) => mirrorColumns(frames, false, signal),
  }),
  hooh: defineEffect({
    label: 'Hooh (mirror bottom)',
    description: 'Mirror the bottom half onto the top.',
    family: 'mirror',
    frameWise: true,
    apply: (frames, { signal }) => mirrorRows(frames, false, signal),
  }),
  woow: defineEffect({
    label: 'Woow (mirror top)',
    description: 'Mirror the top half onto the bottom.',
    family: 'mirror',
    frameWise: true,
    apply: (frames, { signal }) => mirrorRows(frames, true, signal),
  }),
  hflip: defineEffect({
    label: 'Flip horizontally',
    description: 'Flip it left to right.',
    family: 'mirror',
    frameWise: true,
    apply: (frames, { signal }) => hflip(frames, signal),
  }),
  vflip: defineEffect({
    label: 'Flip vertically',
    description: 'Flip it upside down.',
    family: 'mirror',
    frameWise: true,
    apply: (frames, { signal }) => vflip(frames, signal),
  }),

  // colour
  invert: defineEffect({
    label: 'Invert',
    description: 'Invert the colours.',
    family: 'colour',
    frameWise: true,
    apply: (frames, { signal }) => invert(frames, signal),
  }),
  greyscale: defineEffect({
    label: 'Greyscale',
    description: 'Drain the colour out.',
    family: 'colour',
    frameWise: true,
    apply: (frames, { signal }) => greyscale(frames, signal),
  }),
  tint: defineEffect({
    label: 'Tint',
    description: 'Recolour it in shades of one colour.',
    family: 'colour',
    frameWise: true,
    param: { kind: 'colour', default: 'red' },
    apply: (frames, { value, signal }) => tint(frames, value, signal),
  }),
  hue: defineEffect({
    label: 'Hue shift',
    description: 'Turn every colour around the colour wheel.',
    family: 'colour',
    frameWise: true,
    param: {
      kind: 'integer',
      name: 'degrees',
      min: -359,
      max: 359,
      default: 180,
      suggestions: [-90, -30, 30, 60, 90, 120, 180, 270],
    },
    apply: (frames, { value, signal }) => hue(frames, value, signal),
  }),
  posterize: defineEffect({
    label: 'Posterize',
    description: 'Flatten the colours into a few bold bands.',
    family: 'colour',
    frameWise: true,
    param: { kind: 'integer', name: 'levels', min: 2, max: 8, default: 4 },
    apply: (frames, { value, signal }) => posterize(frames, value, signal),
  }),
  rainbow: defineEffect({
    label: 'Rainbow',
    description: 'Cycle it through every colour of the rainbow.',
    family: 'colour',
    apply: (frames, { signal, budget }) => rainbow(frames, signal, budget),
  }),

  // shape
  circle: defineEffect({
    label: 'Circle',
    description: 'Crop it to a circle.',
    family: 'shape',
    frameWise: true,
    apply: (frames, { signal }) => circle(frames, signal),
  }),
  uncaption: defineEffect({
    label: 'Uncaption',
    description: 'Cut the white caption bar off the top.',
    family: 'shape',
    upscales: false,
    apply: uncaption,
  }),
  rotate: defineEffect({
    label: 'Rotate',
    description: 'Turn it clockwise (or anticlockwise with a minus), a quarter turn by default.',
    family: 'shape',
    // Not frame-wise: how far a turned frame may grow depends on how many frames there are.
    param: {
      kind: 'integer',
      name: 'degrees',
      min: -359,
      max: 359,
      default: 90,
      suggestions: [-90, -45, 45, 90, 180],
    },
    outputPage: (width, pageHeight, { value, maxWidth }) =>
      rotatedPagePixels(width, pageHeight, value, maxWidth),
    apply: (frames, { value, signal, maxWidth, budget }) =>
      rotate(frames, value, maxWidth, signal, budget),
  }),
  stretch: defineEffect({
    label: 'Stretch (wide)',
    description: 'Squash it flat so it looks twice as wide.',
    family: 'shape',
    frameWise: true,
    apply: (frames, { signal }) => stretch(frames, signal),
  }),
  squish: defineEffect({
    label: 'Squish (tall)',
    description: 'Squeeze it thin so it looks twice as tall.',
    family: 'shape',
    frameWise: true,
    apply: (frames, { signal }) => squish(frames, signal),
  }),
  tile: defineEffect({
    label: 'Tile',
    description: 'Repeat it in a grid.',
    family: 'shape',
    frameWise: true,
    param: { kind: 'integer', name: 'count', min: 2, max: 8, default: 3 },
    apply: (frames, { value, signal }) => tile(frames, value, signal),
  }),

  // warp
  swirl: defineEffect({
    label: 'Swirl',
    description: 'Twist it into a whirlpool (a negative strength turns the other way).',
    family: 'warp',
    frameWise: true,
    param: { ...strength, min: -warpStrength.max, suggestions: [-5, 1, 5, 10] },
    apply: (frames, { value, signal, budget }) => swirl(frames, value, signal, budget),
  }),
  bulge: defineEffect({
    label: 'Bulge',
    description: 'Blow the middle up like a fisheye lens.',
    family: 'warp',
    frameWise: true,
    param: strength,
    apply: (frames, { value, signal, budget }) => bulge(frames, value, signal, budget),
  }),
  implode: defineEffect({
    label: 'Implode',
    description: 'Suck the middle in like a drain.',
    family: 'warp',
    frameWise: true,
    param: strength,
    apply: (frames, { value, signal, budget }) => implode(frames, value, signal, budget),
  }),
  explode: defineEffect({
    label: 'Explode',
    description: 'Shatter it into shards that blow out from a flash.',
    family: 'warp',
    frameWise: true,
    param: strength,
    apply: (frames, { value, signal, budget }) => explode(frames, value, signal, budget),
  }),
  magik: defineEffect({
    label: 'Magik',
    description: 'Melt it with seam carving, the classic magik.',
    family: 'warp',
    // Not frame-wise: its seams come from the detail of up to 8 frames across the animation.
    param: strength,
    apply: (frames, { value, signal, budget }) => magik(frames, value, signal, budget),
  }),
  wave: defineEffect({
    label: 'Wave',
    description: 'Make it wave like water.',
    family: 'warp',
    param: strength,
    apply: (frames, { value, signal, budget }) => wave(frames, value, signal, budget),
  }),
  ripple: defineEffect({
    label: 'Ripple',
    description: 'Send ripples across it like a pond.',
    family: 'warp',
    param: strength,
    apply: (frames, { value, signal, budget }) => ripple(frames, value, signal, budget),
  }),

  // motion
  spin: defineEffect({
    label: 'Spin',
    description: 'Make it spin.',
    family: 'motion',
    apply: (frames, { signal, budget }) => spin(frames, signal, budget),
  }),
  shake: defineEffect({
    label: 'Shake',
    description: 'Make it shake.',
    family: 'motion',
    apply: (frames, { signal, budget }) => shake(frames, signal, budget),
  }),
  zoom: defineEffect({
    label: 'Zoom',
    description: 'Dramatically zoom into the middle.',
    family: 'motion',
    apply: (frames, { signal, budget }) => zoom(frames, signal, budget),
  }),
  bounce: defineEffect({
    label: 'Bounce',
    description: 'Make it bounce.',
    family: 'motion',
    apply: (frames, { signal, budget }) => bounce(frames, signal, budget),
  }),
  slide: defineEffect({
    label: 'Slide',
    description: 'Scroll it sideways in an endless loop.',
    family: 'motion',
    apply: (frames, { signal, budget }) => slide(frames, signal, budget),
  }),
  fade: defineEffect({
    label: 'Fade',
    description: 'Fade it to black and back.',
    family: 'motion',
    apply: (frames, { signal, budget }) => fade(frames, signal, budget),
  }),

  // overlay
  boom: defineEffect({
    label: 'Boom (explosion reveal)',
    description:
      'Blow it up: a fireball whites out the screen and the picture appears from the fire.',
    family: 'overlay',
    // Its intro frames come before the animation, which keeps the rest of the frames that fit.
    sampling: { frames: (fit) => overlaySourceFrames(boomScene, fit) },
    apply: (frames, { signal, budget }) => boom(frames, signal, budget),
  }),

  // timing
  reverse: defineEffect({
    label: 'Reverse',
    description: 'Play a GIF backwards.',
    family: 'timing',
    needsAnimation: true,
    upscales: false,
    // Sampled to start backwards on the very last frame.
    sampling: { stops: true },
    apply: (frames, { budget }) => reverse(frames, budget),
  }),
  speed: defineEffect({
    label: 'Speed up',
    description: 'Play a GIF twice as fast.',
    family: 'timing',
    needsAnimation: true,
    upscales: false,
    apply: speed,
  }),
  slow: defineEffect({
    label: 'Slow down',
    description: 'Play a GIF at half speed.',
    family: 'timing',
    needsAnimation: true,
    upscales: false,
    apply: slow,
  }),
  freeze: defineEffect({
    label: 'Freeze',
    description: 'Play a GIF once, then stop.',
    family: 'timing',
    needsAnimation: true,
    upscales: false,
    sampling: { stops: true },
    apply: freeze,
  }),
  boomerang: defineEffect({
    label: 'Boomerang',
    description: 'Play a GIF forwards, then backwards.',
    family: 'timing',
    needsAnimation: true,
    // Two frames played forwards then backwards are the same two frames.
    minFrames: 3,
    upscales: false,
    sampling: { frames: boomerangSourceFrames, stops: true },
    apply: (frames, { budget }) => boomerang(frames, budget),
  }),
  jumble: defineEffect({
    label: 'Jumble',
    description: "Shuffle a GIF's frames.",
    family: 'timing',
    needsAnimation: true,
    // Any order of three frames loops as the original or as it reversed.
    minFrames: 4,
    upscales: false,
    apply: (frames, { budget }) => jumble(frames, budget),
  }),
} satisfies Record<string, EffectDefinition>;

export type EffectName = keyof typeof registry;

/** Every effect's definition, by name. */
export const effectRegistry: { readonly [E in EffectName]: EffectDefinition } = registry;

/** Every effect name, in registry order. */
export const effectNames = Object.keys(registry) as readonly EffectName[];

export interface EffectInfo {
  /** the autocomplete name */
  label: string;
  /** one player-facing line */
  description: string;
}

export const effectInfo: { readonly [E in EffectName]: EffectInfo } = registry;

export function isEffectName(value: string): value is EffectName {
  return Object.hasOwn(registry, value);
}

/**
 * The effect `text` names in `/effect`: its name, its label in any case, or an autocomplete choice
 * name as shown (`Deep fry · Filter`). Discord sends the typed text when no suggestion was
 * clicked, so all of them must work. Undefined for anything else.
 */
export function resolveEffectName(text: string): EffectName | undefined {
  const lookup = (part: string) => {
    const key = part.trim().toLowerCase();
    if (isEffectName(key)) return key;
    return effectNames.find((name) => registry[name].label.toLowerCase() === key);
  };
  const cut = text.indexOf(choiceSeparator);
  return lookup(text) ?? (cut >= 0 ? lookup(text.slice(0, cut)) : undefined);
}

export function effectNeedsAnimation(effect: EffectName): boolean {
  return registry[effect].needsAnimation;
}

/** Whether `effect` maps each frame on its own, so frames can be dropped before it (`frameWise`). */
export function effectFrameWise(effect: EffectName): boolean {
  return registry[effect].frameWise;
}

/**
 * Whether the decoder should enlarge a small source to the usual working width. Effects that only
 * retime or crop keep the source's own size, like a plain conversion.
 */
export function effectUpscales(effect: EffectName): boolean {
  return registry[effect].upscales;
}

/** How the size ladder samples an animation for `effect` (see `EffectSpec.sampling`). */
export function effectSampling(effect: EffectName): EffectSampling {
  return registry[effect].sampling;
}

/**
 * The pixels of `effect`'s output page for a source page of `width` x `pageHeight` at a rung of
 * `maxWidth` (see `EffectSpec.outputPage`).
 */
export function effectOutputPage(
  effect: EffectName,
  width: number,
  pageHeight: number,
  value: EffectValue | undefined,
  maxWidth: number,
): number {
  return registry[effect].outputPage(width, pageHeight, value, maxWidth);
}

/** The effect's parameter, or undefined when it takes no value. */
export function effectParam(effect: EffectName): EffectParam | undefined {
  return registry[effect].param;
}

/**
 * Applies `effect` to every frame, with `value` (already parsed for its parameter) or the
 * parameter's default. An effect that needs an animation throws `messages.notAnimated` for a still
 * source, and `fewFramesMessage` for one shorter than its `minFrames`; an effect may throw its own
 * `ImagingError` (`uncaption`: `messages.noCaptionBar`). `signal` is checked between pages.
 * `maxWidth` is the widest the output may be (the size ladder passes its rung's width); without
 * it, the source's width. `budget` is the frames the output may have (the ladder passes its rung's;
 * without it, the encode budget alone).
 */
export async function applyEffect(
  frames: Frames,
  effect: EffectName,
  options: {
    value?: EffectValue;
    signal?: AbortSignal;
    maxWidth?: number;
    budget?: FrameBudget;
  } = {},
): Promise<Frames> {
  const definition = registry[effect];
  if (definition.needsAnimation && frames.pages < 2) throw new ImagingError(messages.notAnimated);
  if (frames.pages < definition.minFrames) {
    throw new ImagingError(fewFramesMessage(definition.minFrames));
  }
  return definition.apply(frames, options.value, {
    signal: options.signal,
    maxWidth: Math.max(frames.width, options.maxWidth ?? frames.width),
    budget: options.budget ?? fullBudget,
  });
}
