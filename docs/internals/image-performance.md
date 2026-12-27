# Image performance: timeouts, frame budget, size ladder, event loop

Read this before changing encoding, frame sampling, the size ladder, concurrency or any per-pixel loop. Rules in brief: [imaging AGENTS.md](../../src/features/imaging/AGENTS.md).

Image jobs share the bot's event loop and have `limits.jobTimeoutMs` (20 s, download included),
one per usable CPU and two at most (`limits.concurrency`). GIF encoding is most of a job, on one
core, and grows with the pixels encoded.

- Startup sizes the work to the machine once (`configureImageWork` in `cpus.ts`, called from
  `src/index.ts`, which logs the result): usable CPUs are `availableParallelism()` (affinity, a
  `--cpuset-cpus`) cut to the cgroup CPU quota rounded down, at least 1. The quota is read best
  effort (`cgroupCpuQuota`: the tightest cgroup v2 `cpu.max` from the process's own group up, else
  a v1 `cpu.cfs_quota_us`), because Node does not reflect it: measured on Node 24.24 (libuv
  1.52.1), `docker run --cpus=1` on a 16-thread host still reports 16, while `--cpuset-cpus=0`
  reports 1. `IMAGE_CONCURRENCY` (1-8) overrides the job count. On a 1-vCPU VPS two worst-case
  animated jobs sharing the core can reach the timeout, so it runs one at a time.
- libvips threads (`sharp.concurrency`) are lowered to the usable CPUs, never raised: sharp's musl
  build (the alpine image) starts one per host core, which a quota then throttles (the glibc build
  starts at one). Measured in `node:24-alpine` under `--cpus=1` on a quiet 16-thread host, a
  convolve, resize and 30-frame 512 x 512 GIF encode took 3.5-3.8 s with 16 threads and 2.7 s
  with 1 (two at once: 7.4 s against 5.6 s).
- `encodeGif` encodes at effort 4 (`gifEffort`). libvips's default, 7, spends 2-5 times the CPU
  on posters, petpet, deepfry, spin and overlays (a 100-frame deepfry took 71 s against 14 s) for
  files 5-14% smaller that look the same. Below 4 saves little more and makes animations bigger.
  The retry rungs (`squeezed`) also drop dithering.
- Delays are written by `gifDelays`: whole centiseconds of at least 20 ms (browsers and Discord
  play one of 10 ms or less at 100 ms). What a frame gains or loses, to the rounding or to that
  minimum, is carried into the next, so the animation keeps its length where later frames can make
  up for it. A frame gives back at most half its own delay and the rest of a debt is dropped, so a
  run of 10-16 ms frames (played at 20 ms, slower) never eats a later pause: at most 20 ms is
  carried. A frame past `maxGifDelayMs` is only cut short.
- The frame budget (`FrameBudget`, `budgetFrames` in `frames.ts`): an output keeps at most the
  frames that fit `limits.encodePixels` (width x page height x frames, 8 million: 30 frames of 512
  x 512, 15 of 512 x 1024, 7 of 512 x 2048), never more than the ladder's first rung encoded. Most
  GIFs are under it (498 x 280 up to 57 frames). Frames over it are sampled evenly
  (`sampleGroups`, `samplePlan`, `sampleFrames`): each kept frame shows its group's first page and
  lasts the whole group, so the animation plays as long, and one that stops still ends on its last
  page (`keptPage`).
- Sampled once, at decode: `decodeCap` (`render.ts`) asks how many frames the op can encode for
  the decoded page size, before any pixel is decoded (`DecodeOptions.maxFrames`), and the strip
  keeps only those. A frame-wise op's page size is learnt by running it on a blank two-frame strip
  (skipped when the whole strip would fit the budget even four times bigger); an effect keeps its
  page size unless it declares `outputPage` (rotate: `rotatedPagePixels`, the turned page that
  fills the rung), and declares in `sampling` when it takes more or fewer source frames than it
  outputs (boomerang, `boomerangSourceFrames`) or must be sampled as an animation that stops
  (freeze, reverse, boomerang); greentext lays its post out first (`greentextLayout`: the text
  only, no frame drawn) for its page height; a template asks with the exact scene it draws
  (`photoDecode` and the templates' decode options: the wanted name and the painting's placard are
  measured). Ops that make frames of their own make no more than the budget (`motionFrames`,
  `stillPose`, `poseWarp`, `boomerangPlan`, `reverse`, `jumble`, triggered's `tickTimeline`), and
  greentext and rotate sample what they are given to it before drawing (a no-op after the
  decode), so the encode keeps every frame drawn and a frame is never computed to be dropped
  (`test/imaging-render.test.ts`: on a 100-frame 512 x 280 GIF greentext used to draw 100 frames
  and encode 81, rotate 45 draw 55 and encode 30). `renderImage` still samples anything over the
  budget before encoding, as a backstop.
- Petpet draws a 256 px square but decodes the whole page, so `decodeCap` holds its decoded pages
  to the budget: square and landscape GIFs keep 100 frames, pages taller than about 312 px at 256
  wide keep fewer (a 32 x 256 GIF, decoded at 256 x 2048, keeps 15).
- Decode chunks (`decodeChunkPages`): sharp keeps no decoder open between calls, so each chunk
  replays the animation from its start and a long source costs the square of its chunk count. A
  chunk is therefore sized by its decoded bytes (`maxChunkBytes`, 48 MB: 163 pages of 320 x 240,
  48 of 512 x 512, 12 of 512 x 2048), never by a fixed page count. Pinned to one core, decoding a
  1,000-page 320 x 240 WebP takes 3.8 s (14 s in chunks of 25 pages) and peaks at 351 MB for one
  job and 487 MB for two (303 and 364 MB); 64 MB saves another 0.8 s for up to 95 MB more. An abort
  is seen between chunks: at most 0.8 s later there, 1.1 s on 240 pages of 1000 x 1000, and about
  twice that with two jobs on the core. When it resizes, sharp blends the edge rows of neighbouring
  pages in one call, so moving a chunk boundary changes a few rows at the top or bottom of the
  pages beside it (about ten when upscaled 8 times); without a resize the bytes are the same for
  any chunk size.
- The size ladder (`renderImage`): 512, 512 squeezed, 384, 256, then 256 with every other frame
  merged. Each rung that encodes caps the frame count of the ones after it: they keep at most as
  many (`budget.frames`), so a narrower rung never encodes more frames or pixels than the one
  before (a pipe's early steps can fit more frames on a narrower page: `bounce > circle > bounce`
  on a 512 x 2048 still made 18, 11, then 16) and the byte prediction by width squared holds
  (`predictRungBytes`; a rung is skipped when 0.9 of its prediction is still over).
  `test/imaging-render-ladder-*.test.ts` and `test/imaging-templates.test.ts` check pages x width x height
  never rises down the ladder for the moving effects, warps, frame-wise ops, boomerang, reverse,
  jumble, pipes and every template.
- Only noisy sources miss the byte limit at the budget: pure noise encodes to 1.37 bytes a pixel
  (10.96 MB for 8 frames of 512 x 1950), and squeezing saves 0% on it and 4-6% on noisy photos.
  So the ladder plans against the job's deadline (`ImageJobs` hands each task its deadline): it
  measures the last rung's build (decode and op) and encode, predicts the next (`predictRungMs`, by
  width squared, a build only for a new width, and the last rung's build only when it follows
  another width) and tries a retry rung between the first and the last only if it and then the
  last rung end by the deadline, each 1.5 times slower than predicted (`rungOutOfTime`). The
  squeezed re-encode at the first width, which saves so little, must also end within the first
  half of the time the render had, so a slow first try goes on to 384 px. The first and last rungs
  are always tried. Each encode stops at the time left (`timeoutSeconds`); decodes and text
  renders keep the job's 20 s as their libvips timeout (the job's signal stops them between
  chunks and pages).
- Measured pinned to one core of a 16-thread desktop (`renderImage`, encode included): 100 noisy
  512 x 512 frames (30 kept) take 2.8 s as a plain GIF and 3-6 s through an effect or template
  (deepfry 5.8 s, magik 5.7 s, polaroid 5.1 s); a 512 x 2048 still 0.3-4.2 s. The encode is 0.5-0.9
  µs a pixel. Pure noise (8 frames of 512 x 1950) misses the byte limit at the first rung: wave,
  magik and rainbow then skip the squeezed re-encode and fit at 384 px in 9.8-10.8 s (with the
  re-encode, 15-16 s). On a core half as fast (an estimate, not measured) the worst first try
  would take about 12 s, after which 384 px would not leave the last rung its time and the ladder
  goes to 256 px; two such jobs sharing one slow core can still come close to the timeout.
- `encodeQuoteFrames` (quotes) and `encodeDrawn` (`/ship`, `/act`) draw canvases of their own and
  have their own ladders; each encode stops at the job's deadline too (`timeLeft`: the task's
  `deadline` is passed through `renderQuote`, `renderConversation` and `producePairImage`'s
  renderer). A quote is 640 x 320 x 37 frames (7.6 million pixels), an action 360 x 220 x 24 at
  most (scale 1) and the ship card one 512 x 320 frame, all fixed; `encodeDrawn` still samples
  anything over `limits.encodePixels` down before encoding. A conversation is 640 wide by up to
  `targetHeight` (720) x 28 frames for five messages, `conversationPixels` (about 12.9 million).
  The text shrinks to stay within that height, but the chain's 600 characters and 16 lines of the
  widest glyphs (`@`, `W`, fullwidth letters, emoji, wrapped) reach 870-940 px with the bundled
  fonts (1330 px with a system font's `﷽`; flat cards take 1-1.6 s), so `conversationPlan` samples
  the timeline down to what fits `conversationPixels` before any frame is drawn (each group of
  frames shows its longest, a hold or a pause, for the whole group: the fades between them go,
  the loop plays as long and still starts and ends on the finished card; 9 frames at
  `limits.maxPageHeight`). This bound is above `limits.encodePixels` (8 million) on purpose: a
  five-message card at 720 px keeps all 28 frames.
  `test/imaging-conversation.test.ts` checks the bound at those inputs.
- The ladder decodes and runs the op again for each width it tries, so an op must stay linear in
  pixels.
- Per-pixel JavaScript runs in slices with a turn of the event loop between them:
  `forRowSlices` (`raster.ts`) runs a page's rows `slicePixels` (128k) at a time, and its turns
  come from `takeTurn`, which gives work running at once (pages drawn together, two jobs) one pass
  of the loop each, so their slices never run back to back. `mapBytes`, `mapPagePixels`, rainbow,
  glitch, `circle`, meme (the text's outline, sliced by its average row's brush stamps, and the
  overlay on each page), jail's pages and the templates' textures use it, and `fractalNoise`
  takes a turn per octave; `renderPages` and `animate` take one per page, `framePhoto` every four
  frames, the mirrors, the flips and the poster loop per page, and the warp engine per slice of
  rows. A slice
  of rainbow's loop takes about 8 ms (twice that the first time, before the JIT), so the longest
  holds on a 512 x 2048 page are about 20 ms (rainbow's first slice 37 ms) where a whole page held
  the loop for 50-120 ms. Glitch held it 16-18 ms a 512 x 2048 page and takes 2 ms a slice; meme's
  outline and page blends held it 9-20 ms and now 2-4 ms; explode, in the warp engine's slices
  already, takes 6-10 ms a slice (its first, before the JIT, 13-18 ms; main-thread CPU time).
  Keep a loop you add under ~15 ms between turns. `test/imaging-event-loop.test.ts` checks the
  turns and that the output is unchanged (glitch, meme and explode against hashes pinned before
  they were sliced).
