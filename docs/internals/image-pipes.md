# Effect pipes

Read this before changing `/pipe`, its parsing, frame budget or ladder behaviour. Rules in brief: [imaging AGENTS.md](../../src/features/imaging/AGENTS.md).

A pipe (`/pipe`, `?pipe deepfry > swirl 5 > speed`) is the `pipe` op: up to `maxPipeSteps` (5)
effects of the registry, the same one any number of times, each applied to what the one before
made. Nothing else can be a step: a step is a registry effect with its typed value, so a new
effect is a step with no change here.

- Parsing (`parsePipeChain` and `parsePipeStep` in `pipe-args.ts`; `parsePipeArgs` in `args.ts`
  first takes the link or user out of a `?pipe` message): steps split on `pipeSeparators` (`>`, `->`, `=>`, `→`, fullwidth `＞`,
  `|` or `,`; no effect name, label or value has one); each is a name or label (`resolveEffectName`,
  any case, read from the most words that name one) and one value (`parseEffectValue`). A step
  that does not parse names itself ("Step 2 (`swirl`): ..."), and two effects with no separator
  between them, a value for an effect without one and two values are told apart from a bad value.
  `pipeText` writes steps back canonically (`hue -30 > tint #ff8800`), which autocomplete keeps for
  the steps before the one it completes. The prefix form takes its sources out first, wherever they
  are (`parsePipeArgs` in `args.ts`: `deepfry><@id>`, `deepfry,https://...`): a mention or a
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
  (then the frame-wise byte test in `test/imaging-render-frame-wise.test.ts` covers it), `upscales` when any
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
