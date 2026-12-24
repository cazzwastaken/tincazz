# imaging: logic behind the image commands

/bubble, /caption, /quote, /greentext, /gif, /avatar, /effect, /pipe, /motivate, /meme, /petpet
(and /hand) and the avatar templates.

## Read when

The detail is in `docs/internals/`. Read the file before changing its area:

| File                                                                 | Read before changing                                                                          |
| -------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| [image-performance.md](../../../docs/internals/image-performance.md) | GIF encoding, frame budget and sampling, size ladder, concurrency, per-pixel loops, any limit |
| [image-effects.md](../../../docs/internals/image-effects.md)         | the effect registry, or adding or changing an effect                                          |
| [image-pipes.md](../../../docs/internals/image-pipes.md)             | `/pipe` parsing, its frame budget or ladder behaviour                                         |
| [image-overlays.md](../../../docs/internals/image-overlays.md)       | overlay effects (`boom`) and their sprite sheets                                              |
| [image-warps.md](../../../docs/internals/image-warps.md)             | warp effects (swirl, bulge, wave...) and magik                                                |
| [image-templates.md](../../../docs/internals/image-templates.md)     | avatar template renderers                                                                     |

## What is where

- Sources: the URL allowlist (`urls.ts`), the capped downloader with redirect checks, source
  picking (attachment, link, reply, message link, avatar, sticker), message-link parsing.
- Rendering: decode, bubble and caption rendering with sharp, the Discord-style message screenshot
  (`message.ts`), GIF encoding with a size ladder, text sanitising, prefix argument parsing.
- Quotes: `quote.ts` (themed avatar, fancy text, attribution), `quote-themes.ts` (every text colour
  at WCAG contrast 4.5 or more on every background stop, `test/quote-themes.test.ts`),
  `quote-conversation.ts` (a reply chain as one card), `quote-chain.ts` (the pure reply-chain walk
  and its text budget), `quote-discord.ts` (fetches only from the quoted message's channel after
  `readableChannel` checks both the invoker and the bot), `quote-buttons.ts` (the `qr:*` restyle
  custom IDs and the per-person restyle throttle).
- Effects: the registry in `effect-registry.ts`, implementations in `effects.ts`, `tint.ts`,
  `colour-effects.ts`, `filter-effects.ts`, `shape-effects.ts`, `motion-effects.ts`,
  `timing-effects.ts`, `overlay-effects.ts` and `warps.ts` (engine in `warp.ts`, `magik.ts`),
  shared helpers in `effect-kit.ts`, parameters in `effect-params.ts`, `/effect` autocomplete in
  `effect-choices.ts`; pipes in `pipe.ts` and `pipe-args.ts`.
- Operations: `effect`, `pipe`, `motivate`, `meme`, `petpet` and `template` in `render.ts`
  (`motivate` decodes its photo at `motivateDecodeBudget` of the page height and strip limits,
  since the poster around it is up to 2.5 times its pixels, and the ladder predicts a rung's width
  in proportion for ops that follow the rung, `rungOutputWidth`).
- The job queue (timeout, concurrency, per-user lock), the `cap:*` caption modal custom IDs,
  pending caption snapshots (`pending-captions.ts`: the "Caption message" target where the bot has
  no cached guild or cannot see the channel, per user and message, 15 minutes, 5 per user, 500 at
  most, lost on restart).
- The Discord adapters, each importing only the ones before it: `discord-inputs.ts` (attachments,
  stickers, avatars, a prefix reply, `messageInputs`, `interactionInputs`, mention names),
  `discord-messages.ts` (`messageSnapshot`, `linkedMessage` and the read checks),
  `discord-produce.ts` (`queuedJob` and the `produce*` family) and `discord-replies.ts`
  (`canAttachFiles`, the prefix cards, `replyWithImage`). For the commands: `slash-options.ts`
  (the `image` / `url` / `user` options) and `prefix-command.ts` (`prefixImageGuard`,
  `runPrefixImage`; it imports AI chat, which imports this folder's index, so it is not exported
  from `index.ts`). Their rules are in `src/commands/image/AGENTS.md`.
- Two-image ops (two avatars on one drawn canvas) use `producePairImage` (`discord-produce.ts`): both
  avatars are downloaded in one queued job through the allowlist (once when they are the same; a
  missing or broken one is `null` and drawn as a placeholder), then the op draws its own canvas.
  `pair.ts` has the shared parts: `avatarDisc` (first frame cut to a circle) and `encodeDrawn`,
  the ladder for drawn frames (redraws at a smaller scale, then halves frames). A produced file can
  carry message `content`, which `replyWithImage` sends with it.

## Where to change things

- **An image source or op**: `source.ts`, `render.ts`, `frames.ts`..., keep the `urls.ts`
  allowlist intact, `test/imaging-*.test.ts` and `fuzz-imaging-*.test.ts`.
- **An avatar template**: a renderer in `templates/`, its case in `templates/ops.ts`, a command in
  `src/commands/image/` (in `utilityCommands`), its help line in the `templates` help topic,
  `docs/templates.md`, `test/imaging-templates.test.ts` (sizes, rung prediction, extreme sources)
  and `test/fuzz-imaging-templates.test.ts` for its arguments.
- **A quote theme**: add it to `quoteThemes`; it must pass the contrast test. Its name is a prefix
  token and a slash choice, so one short lowercase word. Player rules: `docs/quotes.md`.
- **An effect**: one `defineEffect` entry in `effect-registry.ts` (help, aliases, autocomplete and
  usage derive from it) with its implementation, and a row in `docs/effects.md`. Steps below.
- **A warp**: its field, a function calling `poseWarp` or `motionWarp`, a `warp` family entry, the
  tables of `test/imaging-warps.test.ts`, a `docs/effects.md` row
  ([image-warps.md](../../../docs/internals/image-warps.md)).
- **An overlay**: a CC0 sheet and its README row, a scene in `overlay-effects.ts`, an `overlay`
  family entry, tests, a `docs/effects.md` row
  ([image-overlays.md](../../../docs/internals/image-overlays.md)).

## Sources, assets and fonts

- The URL allowlist rule is in the root AGENTS.md: never widen it (SSRF).
- Overlay sheets in `assets/effects/` must be CC0 (or as free), each listed with its source and
  licence in that folder's README: never a clip lifted from a meme, film or stock site.
- Fonts in `assets/fonts/` must be OFL (or similarly licensed) and committed with their licence
  file. The runtime image needs `fontconfig` and `assets/` (see the Dockerfile) to render
  captions, message screenshots, quotes, templates and social cards; production has no other fonts.
- Never add logos, brand art or template pictures: the watermarks are text-only parodies.
- To check text like the image, render with `FONTCONFIG_FILE` pointing at a config whose only
  `<dir>` is `assets/fonts`.

## Event loop and limits

Image jobs share the bot's event loop and have `limits.jobTimeoutMs` (20 s, download included),
one per usable CPU and two at most (`limits.concurrency`; `IMAGE_CONCURRENCY` overrides).

- Keep an op linear in pixels: the ladder decodes and runs it again for each width it tries.
- Per-pixel JavaScript runs in slices with a turn of the event loop between them (`forRowSlices`,
  `raster.ts`); keep a loop you add under ~15 ms between turns (warp slices ~10 ms, 50 ms is the
  limit) and allocate nothing per pixel. Pages of work take a turn each.
- Stay within the frame budget (`budgetFrames`, `limits.encodePixels`, 8 million pixels) and
  `limits.maxStripPixels`: an op that makes or picks frames makes no more than the budget, and no
  narrower ladder rung encodes more frames or pixels than the one before.
- Every encode stops at the job's deadline, every op checks the job's `signal`.

## Cooldown

Every image command has `cooldownDelay: limits.cooldownMs` (10 s per user and command), which
Sapphire takes before the command runs. It is there to space out image jobs, so a run that started
none gives it back (`cooldown.ts`): `imageCooldown(command, userId, run)` wraps the body of each
`chatInputRun`, `contextMenuRun` and hand-written `messageRun` (`runPrefixImage` does it itself),
and `queuedJob` marks the run when its job starts. A usage or validation error, a missing
permission and a job refused before it starts (`busyUser`, `busy`) hand the cooldown back; a job
that started keeps it, failed or not. A branch that makes no image but should stay limited calls
`keepImageCooldown()` (`/act stats`). "Caption message" is not wrapped: its modal renders later,
outside the command, so opening it is what the cooldown limits. The denial text is still
Sapphire's, sent by `listeners/command-denied.ts`. `test/image-cooldown.test.ts` covers it.

## Adding an effect

1. Write `(frames: Frames, ...) => Frames | Promise<Frames>` in any file of this folder, using
   `effect-kit.ts` (`mapPages`, `mapBytes`, `mapPagePixels`, `animate`, `motionFrames`, ...).
   Never import the registry from it.
2. Add one entry to `registry` under its family's comment (a new family also goes in
   `effectFamilies`). `apply` gets `{ value, signal, maxWidth, budget }`: keep the output no wider
   than `maxWidth` (the size ladder rung) and pass `budget` to anything that makes frames.
3. For a value, set `param` (colour or integer); parsing and suggestions come from
   `effect-params.ts`.
4. Set `frameWise: true` only when every output frame comes from its own source frame alone, at one
   size whatever the frame count.
5. Tests: `test/imaging-effects.test.ts` or `test/imaging-more-effects.test.ts`, and for a new value
   kind `effect-params.ts`'s.

Prefer a sharp operation per page (`mapPages`; restore alpha with `copyAlpha` after one that
changes it). Anything random comes from `seededRandom`, drawn before pages render, so output is the
same every time. A still turned into motion loops forever (`motionLoop`); an animation keeps its
loop count. The name is one lower-case word no other command uses as a name or alias
(`test/image-effect-commands.test.ts`). Add a favourite to `popularPicks` (`effect-choices.ts`)
if it deserves it, and take one out: the list is full at 25. The full contract (sampling, `outputPage`, loop cycles, value
parsing) is in [image-effects.md](../../../docs/internals/image-effects.md).

## Pipes

A pipe is the `pipe` op: up to `maxPipeSteps` (5) registry effects in one job, one decode, one
deadline, one frame budget, one encode, so a new effect is a step with no change. Detail:
[image-pipes.md](../../../docs/internals/image-pipes.md).

## Petpet

`petpet.ts` draws the classic hand (`assets/petpet/hand.png`, five 112 x 112 frames, source in its
README) over the image, cropped to its centred square, with the benisland generator's frame
offsets, squish and scale (`petpetFrame`), all in 112 px units scaled to the canvas (256 px at the
first rungs). The hand is scaled up with lanczos3: the sheet is 112 px wherever it is published.
A still makes one pat of 5 frames of 60 ms; an animation plays through in whole pats
(`petpetTimeline`). `/hand` is the same op with `hand: 'cartoon'` (`petpet-cartoon.ts`, 10 frames
of 60 ms and a squeeze of its own), sent as `hand.gif`.

## Quotes

The default theme (`classic`) must keep drawing exactly what it did before themes (the theme code
reduces to the old blends on black). A theme with `still: true` (`static`) is one still frame of
the finished card in a plain look (Noto Sans text without quotation marks, `- Name` leant by
`slant`, the handle alone, no dust or year): `stillFrame` draws it, for a single quote and a chain
alike, and its own sizes (`stillQuoteSizes`, `stillSignatureSizes`, `stillMetaSize`) keep the
card's margins. A chain is trimmed from the top (older messages left out), never cut, and every
message in it passes `writtenByPerson` and `quoteText`.

## Avatar templates

One `ImageOperation` kind, `template`, carries a `TemplateOp` (triggered, wanted, jail, rip,
watermark, frame) whose text the command already sanitised and resolved, so rendering looks
nothing up; `templates/ops.ts` routes it to its decode options and renderer. Scenes are sized from
the rung, never the source. Everything is drawn procedurally. User text and display names pass
`drawableText` (`glyphs.ts`) because production has only `assets/fonts`, and user text goes through
Pango (`renderTextRaster`), never SVG. Decode asks for exactly the frames the animated page can
encode. Detail: [image-templates.md](../../../docs/internals/image-templates.md).
