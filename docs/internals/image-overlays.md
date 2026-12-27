# Overlay effects

Read this before adding or changing an overlay (`boom`). Rules in brief: [imaging AGENTS.md](../../src/features/imaging/AGENTS.md).

The `overlay` family plays a found animation over the picture, like a green screen clip: a sprite
sheet on transparency in `assets/effects/` (CC0 or as free, each listed with its source and licence
in that folder's README; never a clip from a meme, film or stock site). `overlay-effects.ts` has
the engine, `playOverlay`, and one declarative `OverlayScene` per effect (`boomScene`): the sheet
(`order` replays its cells in another order: the explosion's spark comes before its glow), how far
it covers the page (`cover`, in page long sides, centred), the intro's length and frames, how long
a still holds the clean picture, and an optional black `revealAt` and `flash`.

- Output: the intro is the sheet played through once, sampled to the frames it gets, over the first
  page. A still is its clean page held `holdMs`, then the intro, looping forever: the clean page
  comes first because thinning (`halveFrames` on the last rung, `sampleFrames` after a pipe step)
  keeps each group's first page, so a clean page at the end could be dropped and leave the GIF on
  the fire (and Discord shows the first frame when GIFs do not play). An animation is the intro,
  then its own frames with their delays and loop count, sampled to the frames left. The intro takes at most
  `introFrames`, all but one frame of a still's budget and half of an animation's, so a slideshow
  gets the same short intro (no long black frame) and a 512 x 2048 still gets 6 frames and its
  hold. `sampling.frames` (`overlaySourceFrames`) tells the decode how many source frames that
  leaves, so the ladder decodes only those.
- Drawing is sharp's only (an extract and resize of the cell, then a composite over the page, a
  flash as a created colour), one page at a time through `renderPages` with a turn before each:
  no per-pixel JavaScript. The sheet is decoded once and cached (a failed read is tried again).
  A sheet cell is upscaled from its own size (the explosion's is 128 px), so it is soft on a big
  page; that is the sheet, not a bug.
- `revealAt` keeps the page opaque black before it (a transparent sticker too, which gets its
  transparency back after). Start a flash at the reveal: white over the black reads as grey.

To add one: the sheet and its README row, a scene in `overlay-effects.ts`, an entry in the
`overlay` family with `sampling: { frames: (fit) => overlaySourceFrames(scene, fit) }`, tests like
`test/imaging-overlay-effects.test.ts` (timeline, budget, transparency, animation) and the
not-frame-wise list in `test/imaging-render-frame-wise.test.ts`, the ladder list in
`test/imaging-render-ladder-effects.test.ts`, and a row in `docs/effects.md`.
Render it on a photo, a sticker, a wide and a 512 x 2048 image, a GIF and a slideshow and look at
the frames.
