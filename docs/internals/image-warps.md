# Warp effects and magik

Read this before adding or changing a warp or magik. Rules in brief: [imaging AGENTS.md](../../src/features/imaging/AGENTS.md).

The `warp` family (swirl, bulge, implode, explode, magik, wave, ripple) bends the picture through
the warp engine in `warp.ts`; the fields and effects are in `warps.ts`, magik in `magik.ts`.

- A warp is an inverse map, a `WarpField`: for every output pixel, the source point it shows (a
  pixel's centre at +0.5), written a range of rows at a time. A field is a pure function of the
  frame size and its amount (and phase, for wave and ripple): the identity at amount 0, every point
  inside the frame, never NaN (`test/imaging-warps.test.ts` checks each field for all three). A lit
  field also writes a light per pixel from -1 (black) to 1 (white): ripple's glints, explode's
  cracks and flash.
- `warpFrames` samples bilinearly on premultiplied alpha (no dark fringe at transparent edges),
  reads outside the source as its nearest edge pixel, and computes a map once for consecutive
  frames that share a field (every frame of a GIF under a pose warp). Where the map shrinks the
  source (its step between neighbouring pixels passes `supersample.from`, 1.5 source pixels: a
  strong swirl, implode's middle, magik's seams), a pixel averages 2 x 2 points over its footprint,
  3 x 3 past 3; one point there skipped whole lines of line art and text, aliasing into moiré.
  Elsewhere it stays one inline point, so most warps cost no more.
- It works `warpSlicePixels` (32k) pixels at a time with a turn of the event loop between slices
  (`yieldToLoop` from `raster.ts`, then a check of the job's `signal`), because the gateway
  heartbeat shares the loop. A fully supersampled slice (swirl at 10) takes about 10 ms; keep any
  loop you add under ~10 ms between turns (50 ms is the limit). Tabulate per-pixel `**`,
  `Math.sin` and the like once per field (`lensField` and `rippleField` do): computed per pixel,
  they made those fields up to five times slower.
- `poseWarp(frames, fieldAt(amount))`: a still eases in, holds and eases back out (`stillPose`:
  `poseTimeline`'s 12 frames, or fewer and longer ones where 12 would pass the encode budget, like
  `motionFrames`); a GIF gets the full warp on the frames the budget keeps through one map, so
  swirl, bulge, implode and explode are `frameWise`. `motionWarp(frames, still, fieldAt(phase))`: a
  still loops 12 frames of 80 ms and a GIF gets `loopCycles` whole cycles over the frames kept
  (`motionFrames`), so a slideshow still moves. Magik (its seams come from several frames), wave
  and ripple are not frame-wise.
- Explode is shards, not a lens profile: 11 seeded wedges round the centre, each pushed out (over a
  lens through the corners, at most 4 times in the middle, never an infinite blow-up) and twisted
  a little differently, so their edges break apart; its light darkens the cracks and flashes the
  middle. Its shards are not symmetric, unlike the other lens warps.

To add a warp: its field in `warps.ts` (or a new file), a function
`(frames, strength, signal, budget)` that maps the strength to an amount and calls `poseWarp` or
`motionWarp`, passing `budget` on (a `FrameBudget`: the frames this render may make), an entry in the `warp`
family with `param: strength` (and `frameWise: true` for a pose warp), the field in the tables of
`test/imaging-warps.test.ts` and a row in `docs/effects.md`. Render it on a photo, line art or
text, a transparent sticker, a GIF and a slideshow GIF at strengths 1, 5 and 10 and look at the
frames before settling its numbers: strength 1 should already show.

Measured on a quiet 16-thread desktop (`renderImage`, encode included): a 512 x 2048 still takes
2.0-4.2 s (`spin` 2.0 s, `wave` 4.2 s) in its 6 or 7 frames; a worst-case GIF of 100 noisy 512 x
512 frames, 30 of them kept, takes 4.1-5.6 s (plain `/gif` 2.7 s, `spin` 4.1 s, `magik` 5.6 s).
The event loop is held 20 ms at most. Every warp, magik, wave and ripple included, warps only the
frames kept: on that GIF the decode and warp take 0.7 s (`wave`) to 1.3 s (`swirl`), the rest is
the encode.

### Magik

Seam carving every frame at full size in JavaScript is far too slow, and a carve per frame flickers
(each frame gets different seams). Magik carves once per job, on a grid of source positions:

- The grid (`magikGridSize`): the frame shrunk to 0.375 of its long side, at most 192 cells and at
  least 8, with brightness times coverage averaged over up to 8 frames (sharp does the resize).
- Energy: each cell's brightness difference to its four neighbours, plus a fixed seeded jitter so
  seams through flat areas spread out instead of piling up. Detail finer than a cell (about 2.7 px
  of a 512 px frame) is averaged away and melts like the plain parts.
- Vertical and horizontal seams alternate in proportion (dynamic programming over the energy), and
  only the cells next to a removed seam get their energy updated. A still snapshots the grid at
  each pose amount.
- The grid that survives is stretched back over the frame as a warp field, so every frame is
  sampled at full resolution, through the warp engine.

Strength is the share of each side carved (`magikFraction`): 19% at 1, about half at 5, 75% at 10.
On the largest grid a carve takes 27-64 ms (strength 1-10), in slices of `magikGrid.sliceCells`
(about one seam); carving each of 100 frames would put 2.7-6.4 s on the event loop. A 100-frame
512 x 512 magik (30 frames kept) takes about 1.2 s before encoding, a still 0.3 s.
`test/imaging-magik.test.ts` bounds the carve by the cells its seam searches visit, not by time.
