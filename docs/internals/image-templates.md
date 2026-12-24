# Avatar templates in detail

Read this before adding or changing a template renderer. Rules in brief: [imaging AGENTS.md](../../src/features/imaging/AGENTS.md).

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
dropped). `||Spoilers||` are left out, so text that is all spoiler is treated as no text given (`sanitizeTemplateText` returns it empty); text of which nothing can be drawn is refused (`undrawableText`); a name falls back to the next one. Ask SVG
text only for bundled weights (`svgFonts`). To check like the image, use the `FONTCONFIG_FILE` check in the imaging AGENTS.md. Never add logos, brand art or template pictures: the watermarks are text-only
parodies. A still source gives a still GIF (triggered always moves); an animation keeps its frames
up to the frame budget (see [image performance](image-performance.md); animated posters and scenes are drawn at three quarters
of the rung or less, so more frames fit).
