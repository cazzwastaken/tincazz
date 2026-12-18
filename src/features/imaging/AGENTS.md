# imaging: logic behind /bubble, /caption, /quote, /greentext, /gif, /avatar, /effect, /pipe, /motivate, /meme, /petpet and the avatar templates

The URL allowlist (`urls.ts`), the capped downloader with redirect checks, source picking
(attachment, link, reply, message link, avatar, sticker), message-link parsing, decode, bubble and
caption rendering with sharp, the Discord-style message screenshot (`message.ts`), the quote card
(`quote.ts`: themed avatar, fancy text, attribution; `quote-themes.ts`: the themes, each text
colour at WCAG contrast 4.5 or more on every background stop, `test/quote-themes.test.ts`;
`quote-conversation.ts`: a reply chain drawn as one conversation card; `quote-chain.ts`: the pure
reply-chain walk and its text budget; `quote-discord.ts`: the Discord side, fetching only from the
quoted message's channel after `readableChannel` checks both the invoker and the bot;
`quote-buttons.ts`: the `qr:*` restyle button custom IDs and the per-person restyle throttle),
GIF encoding with a size ladder, effects (the registry in `effect-registry.ts`, implementations in
`effects.ts`, `tint.ts`, `colour-effects.ts`, `filter-effects.ts`, `shape-effects.ts`,
`motion-effects.ts`, `timing-effects.ts`, `overlay-effects.ts` (see "Overlays") and `warps.ts`
(engine in `warp.ts`, `magik.ts`), shared
helpers in `effect-kit.ts`, parameters in `effect-params.ts`, `/effect` autocomplete in
`effect-choices.ts`; see below), effect pipes (`pipe.ts`, `pipe-args.ts`; see "Pipes"), the
`effect`, `pipe`, `motivate`, `meme`, `petpet` and `template`
operations in `render.ts` (`motivate` decodes its photo at `motivateDecodeBudget` of the page
height and strip limits, since the poster around it is up to 2.5 times its pixels, and the ladder
predicts a rung's width in proportion for ops that follow the rung, `rungOutputWidth`), the job
queue (timeout, concurrency, per-user lock), prefix argument parsing, text sanitising, the `cap:*`
caption modal custom IDs, pending caption snapshots (`pending-captions.ts`: the "Caption message"
target where the bot has no cached guild or cannot see the channel, per user and message, 15
minutes, 5 per user, 500 at most, lost on restart) and the Discord adapters.

Two-image ops (two avatars on one drawn canvas) use `producePairImage` (`discord.ts`): both
avatars are downloaded in one queued job through the allowlist (once when they are the same; a
missing or broken one is `null` and drawn as a placeholder), then the op draws its own canvas.
`pair.ts` has the shared parts: `avatarDisc` (first frame cut to a circle) and `encodeDrawn`, the
ladder for drawn frames (redraws at a smaller scale, then halves frames). A produced file can carry
message `content`, which `replyWithImage` sends with it.

Avatar templates (`templates/`): one `ImageOperation` kind, `template`, carries a `TemplateOp`
(triggered, wanted, jail, rip, watermark, frame) whose text the command already sanitised and
resolved (`sanitizeTemplateText` limits in `templateText`, `wantedOp` and `ripOp` fill names, the
per-user bounty `defaultBounty` and `ripYears`), so rendering looks nothing up. `ops.ts` routes a
template to its decode options and its renderer. Scenes are sized from the rung, never the source,
so outputs follow the rung for `rungOutputWidth`; a photo in a box of a clamped shape decodes at
twice the box's width, capped at the rung (`photoDecode`), so a wide source is cropped and scaled
down rather than up. Each template's decode asks for exactly the frames its animated page can
encode (`budgetFrames` of the scene it draws for that source: the wanted name and the painting's
placard are measured), so the strip holds only what the op draws and the template draws every frame
it is given; every page is still read. Only `firstMs` skips reading:
triggered plays only an animation's first two seconds, so a GIF whose first frame lasts that long
becomes one frame and shakes like a still. `framePhoto` yields to the event loop every four
frames. Lines in Barlow Condensed (`displayFont`) or DM Serif Display (names, rewards, the TV
subtitle, the rip stone, the painting's title) use `displayMarkup`, so Cyrillic and Greek are set
in Noto Sans SemiBold instead of the thin regular face Pango's fallback picks; long names wrap onto two lines (`fitName`) and the painting's placard grows with its title
(`placardText`). Everything is drawn procedurally: SVG shapes and fixed labels
(`label`, with the bundled faces registered for librsvg by `ensureTemplateFonts`), seeded noise
textures (`valueNoise`, `fractalNoise`), and user text through Pango (`renderTextRaster`) for its
emoji fallback. Production has no system fonts, only `assets/fonts`: user text and display names
pass `drawableText` (`glyphs.ts`, the bundled faces' `cmap` tables), which leaves out graphemes no
bundled face draws (a script without a face in `scriptFontFiles` would be boxes) and cuts colour emoji sequences the
monochrome emoji font shows as blobs (an emoji ZWJ sequence to its first emoji, a ZWJ inside a letter kept, flags to a plain flag, skin tones
dropped). `||Spoilers||` are left out. Text left empty is refused (`undrawableText`); a name falls back to the next one. Ask SVG
text only for bundled weights (`svgFonts`). To check like the image, render with `FONTCONFIG_FILE`
pointing at a config whose only `<dir>` is `assets/fonts`. Never add logos, brand art or template pictures: the watermarks are text-only
parodies. A still source gives a still GIF (triggered always moves); an animation keeps its frames
up to the frame budget (see "Performance"; animated posters and scenes are drawn at three quarters
of the rung or less, so more frames fit).

## Where to change things

Adding an avatar template: a renderer in `templates/`, its case in `templates/ops.ts`, a command in
`src/commands/image/` (in `utilityCommands`), its help line in the `templates` help topic,
`docs/templates.md`, `test/imaging-templates.test.ts` (sizes, rung prediction, extreme sources) and
`test/fuzz-imaging-templates.test.ts` for its arguments.

Adding an image source or op: `source.ts`, `render.ts`, `frames.ts`..., keep the `urls.ts`
allowlist intact, `test/imaging-*.test.ts` and `fuzz-imaging-*.test.ts`. The allowlist and font
rules are in the root "Images".

## Performance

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
- The size ladder (`renderImage`): 512, 512 squeezed, 384, 256, then 256 with every other frame
  merged. Each rung that encodes caps the frame count of the ones after it: they keep at most as
  many (`budget.frames`), so a narrower rung never encodes more frames or pixels than the one
  before (a pipe's early steps can fit more frames on a narrower page: `bounce > circle > bounce`
  on a 512 x 2048 still made 18, 11, then 16) and the byte prediction by width squared holds
  (`predictRungBytes`; a rung is skipped when 0.9 of its prediction is still over).
  `test/imaging-render.test.ts` and `test/imaging-templates.test.ts` check pages x width x height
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
  the loop plays as long and still starts and ends on the finished card; 7 frames at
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

## Petpet

`petpet.ts` draws the classic hand (`assets/petpet/hand.png`, five 112 x 112 frames, source in its
README) over the image, cropped to its centred square, with the benisland generator's frame
offsets, squish and scale (`petpetFrame`), all in 112 px units scaled to the canvas (256 px at
the first rungs). The hand is scaled up with lanczos3: the sheet is 112 px wherever it is
published, and no larger version was found. A still makes one pat of 5 frames of 60 ms; an
animation plays through in whole pats (`petpetTimeline`). `/hand` is the same op with
`hand: 'cartoon'`: the bot's earlier drawn hand (`petpet-cartoon.ts`, 10 frames of 60 ms and a
squeeze of its own), sent as `hand.gif`.

## Quotes

The default theme (`classic`) must keep drawing exactly what it did before themes (the
theme code reduces to the old blends on black). A new theme goes in `quoteThemes` and must pass the
contrast test; its name is a prefix token and a slash choice, so keep it one short lowercase word.
A theme with `still: true` (`static`) is one still frame of the finished card in a plain look
(Noto Sans text without quotation marks, `- Name` leant by `slant`, the handle alone, no dust or year): `stillFrame` draws it, for a single quote and a chain alike, and its own sizes
(`stillQuoteSizes`, `stillSignatureSizes`, `stillMetaSize`) keep the card's margins.
A chain is trimmed from the top (older messages left out), never cut, and every message in it
passes `writtenByPerson` and `quoteText`. Player-facing rules: `docs/quotes.md`.

## Effects

`effect-registry.ts` is the one list of effects: each `defineEffect` entry declares its label,
description, `family`, `needsAnimation` (still images refused), `minFrames` (shorter animations
refused with `fewFramesMessage`: `boomerang` 3, `jumble` 4), `frameWise` (frames can be dropped
before it, default false), `upscales` (default true), `sampling` (how the ladder samples a long
animation for it, see "Performance": `frames` when it takes more or fewer source frames than it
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
   `effectFamilies`), e.g. `apply: (frames, { signal }) => swirl(frames, signal)`. The context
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
   `test/imaging-render.test.ts` then checks its bytes. A frame-wise effect never needs an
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
plus the first effect of any family none of them covers. Add a new favourite there if it deserves
it (25 at most).

The name must be one lower-case word that no other command uses as a name or alias
(`test/image-effect-commands.test.ts` checks it). The prefix form reads the value from the first
word after the effect name that is not a link or user (`?tint red <link>`, `?tint <link> red`; a
17-20 digit number is a user ID, never a value); `/effect` has a `value` option, checked in
`chatInputRun`, which also accepts a label or a suggestion's name as shown. A colour is a name,
`#rgb`, `#rrggbb`, or a bare six-digit code with a digit in it (`decade` is not a colour).

## Pipes

A pipe (`/pipe`, `?pipe deepfry > swirl 5 > speed`) is the `pipe` op: up to `maxPipeSteps` (5)
effects of the registry, the same one any number of times, each applied to what the one before
made. Nothing else can be a step: a step is a registry effect with its typed value, so a new
effect is a step with no change here.

- Parsing (`pipe-args.ts`): steps split on `pipeSeparators` (`>`, `->`, `=>`, `→`, fullwidth `＞`,
  `|` or `,`; no effect name, label or value has one); each is a name or label (`resolveEffectName`,
  any case, read from the most words that name one) and one value (`parseEffectValue`). A step
  that does not parse names itself ("Step 2 (`swirl`): ..."), and two effects with no separator
  between them, a value for an effect without one and two values are told apart from a bad value.
  `pipeText` writes steps back canonically (`hue -30 > tint #ff8800`), which autocomplete keeps for
  the steps before the one it completes. The prefix form takes its sources out first, wherever they
  are (`parsePipeArgs`, `pipeSource`: `deepfry><@id>`, `deepfry,https://...`): a mention or a
  wrapped link has a `>` of its own, and a bare link ends at a separator, except a `,` or `|`
  that a step, link or user ID does not follow (`?ex=1,2` stays in the link, as for the other
  commands).
- One job (`applyPipe`): one download, one decode, one deadline, one frame budget and one encode.
  The steps get the job's `signal`, the rung's `maxWidth` and `budget`, and the event loop gets a
  turn between steps (the timing effects copy whole pages without one). A step that makes frames
  hands them on, so `spin > speed` works on a still and `speed > spin` is refused at step 1. After
  each step the strip is sampled to what its pages may encode (`pipeBudgetFrames`, as the encode
  would), so no step hands on more pixels than the budget (`rotate` after `spin` grows its pages).
  A step's input is let go once it has run: no local or argument of a suspended function holds a
  strip (`applyPipe` keeps it in a holder, `buildRung` hands the decoded one on in a callback), so
  one strip less is alive between steps (peak external memory down about 20 MB on 22 frames of
  512 x 512; RSS the same within noise).
- The op derives what the ladder asks of an effect: it is `frameWise` only when every step is
  (then the frame-wise byte test in `test/imaging-render.test.ts` covers it), `upscales` when any
  step does, and samples (`pipeSampling`) for its first step that is not frame-wise (`boomerang`
  after `deepfry` takes about half the frames), as an animation that stops when any step stops.
  `decodeCap` runs the frame-wise steps before that one on the blank strip (`pipeFrameCap`) and
  keeps the fewest frames any of their pages allows, then what fits the pages that step makes of
  theirs (`effectOutputPage`: `squish > spin` decodes for squish's narrower pages, `rotate 45` for
  its bigger turned ones). A pipe of one step decodes and draws exactly what the effect alone does
  (`test/imaging-pipe.test.ts` checks every effect).
- A narrower rung decodes no more source frames than the ladder's first (`buildRung`'s
  `sources`): a step that makes frames from few (spin plays a short strip twice) would otherwise
  make more from the more frames a narrower page fits, and the pixels would rise down the ladder.
- Five steps are up to five effects' work before one encode, so from the third step a page counts
  for more of the frame budget (`pipePageWeight`: 0.18 more a step, `pipeBudgetFrames`): three
  steps keep 25 frames of 512 x 512, four 22 and five 19, where one effect keeps 30. One or two
  steps keep the whole budget, so a pipe of one step is the effect. The decode cap, the budget each
  step gets and the sampling after it all use the weighed pages.
- Measured pinned to one core (`taskset -c 0`, a 16-thread desktop, `configureImageWork` giving
  one job and one libvips thread, `renderImage`, encode included) on 100 noisy 512 x 512 frames:
  five `swirl 10` took 12.6 s at 30 frames and 16.5 s when the first try missed the byte limit
  (forced with a 4 MB limit; no chain missed the real one on that GIF), and timed out at 20 s on a
  core slowed by load on its sibling. Weighed from the fourth step, three `swirl 10` (30 frames)
  were the slowest: 10.2 s, 13.4 s on a miss. Weighed from the third, the slowest first tries take
  8.2-8.6 s (two to five `swirl 10` at 30, 25, 22 and 19 frames), against 6.9 s for `deepfry` and
  5.9 s for `swirl 10` alone in the same runs; a forced miss ends at 384 px in 13.7-14.1 s, where
  the slower first tries left time only for 256 px (`deepfry` alone 9.2 s at 256 px). A 512 x 2048
  still takes 2.9-5.7 s.
- Event loop holds, pinned to one core: whole pipe jobs 27-90 ms, single effects 27-69 ms in the
  same runs, over the ~50 ms target on one core and the same in kind. The largest holds are the
  decode (17-49 ms) and `deepfry` (23-58 ms, alone or chained), where libvips work and the main
  thread share the core; pipes leave both as they were. The other steps held 10-33 ms, the encode
  6-12 ms, and no step boundary held the loop. Unpinned, pipes held 15-23 ms.

## Overlays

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
not-frame-wise and ladder lists in `test/imaging-render.test.ts`, and a row in `docs/effects.md`.
Render it on a photo, a sticker, a wide and a 512 x 2048 image, a GIF and a slideshow and look at
the frames.

## Warps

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

To add a warp: its field in `warps.ts` (or a new file), a function `(frames, strength, signal)`
that maps the strength to an amount and calls `poseWarp` or `motionWarp`, an entry in the `warp`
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
