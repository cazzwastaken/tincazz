# Image effects: the registry in detail

Read this before adding or changing an effect. Rules in brief: [imaging AGENTS.md](../../src/features/imaging/AGENTS.md).

`effect-registry.ts` is the one list of effects: each `defineEffect` entry declares its label,
description, `family`, `needsAnimation` (still images refused), `minFrames` (shorter animations
refused with `fewFramesMessage`: `boomerang` 3, `jumble` 4), `frameWise` (frames can be dropped
before it, default false), `upscales` (default true), `sampling` (how the ladder samples a long
animation for it, see [image performance](image-performance.md): `frames` when it takes more or fewer source frames than it
outputs, `stops` to sample it as an animation that stops), `outputPage` (the pixels of an output
page whose size changes with the value, so the decode keeps the frames that fit it: `rotate`), an
optional `param` and `apply`.
`effectNames`, `effectInfo`, the prefix aliases, the help aliases and the `/help effects` list,
`/effect` autocomplete and the usage text all derive from it. Player-facing descriptions live in
`docs/effects.md` (one table per family): add a row there too.

To add an effect:

1. Write `(frames: Frames, ...) => Frames | Promise<Frames>` in any file of this folder
   (`effects.ts`, or a new one like `warps.ts`), using `effect-kit.ts` (`mapPages`, `mapBytes`,
   `mapPagePixels`, `animate`, `motionFrames`, ...). Never import the registry from it.
2. Add one entry to `registry` under its family's comment (a new family also goes in
   `effectFamilies`), e.g. `apply: (frames, { value, signal, budget }) => swirl(frames, value, signal, budget)`. The context
   is `{ value, signal, maxWidth, budget }`: `maxWidth` is the size ladder rung's width
   (`applyEffect` without one: the source's), for an effect that changes the shape (`rotate`);
   `budget` is the frame budget (`budgetFrames(width * pageHeight, budget)` frames at most), for an
   effect that makes or picks frames of its own (pass it to `animate`, `motionFrames`,
   `poseWarp`, `motionWarp`).
3. For a value, set `param`: `{ kind: 'colour', default: 'red' }` or `{ kind: 'integer', name:
   'count', min: 2, max: 8, default: 3, suggestions?: [...] }`. `apply` then gets it typed (`Rgb`
   or `number`), the default when none was given: `apply: (frames, { value }) => tile(frames,
   value)`. Parsing, errors and suggestions come from `effect-params.ts`; no other file changes.
4. If every output frame comes from its own source frame alone, at one size whatever the frame
   count (no motion, retiming or reading one frame for all), set `frameWise: true`, so frames
   over the encode budget are dropped before it runs; the frame-wise test in
   `test/imaging-render-frame-wise.test.ts` then checks its bytes. A frame-wise effect never needs an
   animation, several frames or a `sampling` of its own (`test/imaging-effects.test.ts`).
5. Tests: `test/imaging-effects.test.ts` or `test/imaging-more-effects.test.ts` (output; the
   registry and render checks run over every effect already) and, for a new value kind,
   `effect-params.ts` with its tests.

Effects run on the bot's event loop, so:

- Prefer a sharp operation per page (`mapPages`; it runs in libvips's threads). Restore alpha with
  `copyAlpha` after one that changes it (`convolve`). `modulate` is slow: a hue turn in JavaScript
  is faster.
- Per-pixel JavaScript runs a slice of rows at a time with a turn of the event loop between slices
  (`forRowSlices`): `mapBytes` for a per-pixel colour map, `mapPagePixels` for any other same-size
  page work (`run` gets the rows `start` to `end`; `align` keeps blocks of rows together), and
  `animate` for a moving effect (frames from `motionFrames`, the loop from `motionLoop`; a heavy
  `draw` slices its page with `forRowSlices`, like `rainbow` and `glitch`). Each checks `signal`.
  Avoid allocating per pixel (no arrays or destructuring in the inner loop).
- A moving effect makes at most the frames the budget allows (`motionFrames`): a tall still gets
  fewer, longer frames over the same loop (rainbow keeps its 24 up to 512 x 651; 512 x 2048 gets
  7); a long animation is sampled down evenly to what fits, and a short one is played over again
  only as far as the budget allows, so the encode keeps every frame drawn (a two-frame GIF never
  loses its second frame). Its cycles over an animation come from `loopCycles(totalMs,
  msPerCycle, frames)` over the frames kept (about one per `msPerCycle`, at most one per 6
  frames, so a slideshow does not alias and spin turns at most 60 degrees a frame). Something
  that changes at its own pace reads `MotionFrame.start` (ms), like `glitch` holding each glitch
  100 ms.
- Anything random comes from `seededRandom` and is drawn before the pages are rendered (several
  render at once), so the output is the same every time.
- Keep the output within the decode limits: no wider than the source, or than the context's
  `maxWidth` for an effect that changes the shape (the size ladder predicts a rung's width in
  proportion, `rungOutputWidth`; check a new one with a `renderImage` test that steps down, as for
  `rotate` in `test/imaging-render.test.ts`), at most the budget's frames (see `boomerangPlan`:
  work out the pages shown first and copy only those) and `limits.maxStripPixels` in all
  (`rotatedSize`), and sizes derived from the
  width so a smaller ladder rung looks the same (pixel-scale detail is the exception: `sharpen`'s
  3x3 kernel, and `dither`'s 2 px dots, which would break a photo up if they grew).
- A still turned into motion loops forever (`motionLoop`); an animation keeps its loop count.

With nothing typed, `/effect` offers `popularEffects` (`effect-choices.ts`): hand-picked favourites
plus the first effect of any family none of them covers. Add a new favourite to `popularPicks`
there if it deserves it, and take one out: the list is full at 25.

The name must be one lower-case word that no other command uses as a name or alias
(`test/image-effect-commands.test.ts` checks it). The prefix form reads the value from the first
word after the effect name that is not a link or user (`?tint red <link>`, `?tint <link> red`; a
17-20 digit number is a user ID, never a value); `/effect` has a `value` option, checked in
`chatInputRun`, which also accepts a label or a suggestion's name as shown. A colour is a name,
`#rgb`, `#rrggbb`, or a bare six-digit code with a digit in it (`decade` is not a colour).
