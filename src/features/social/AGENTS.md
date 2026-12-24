# social: /ship and /act

Two-person fun commands. The commands live in `src/commands/image/` (category `image`), so they
get the image commands' rules: `everywhere` with an entry in `utilityCommands`, the image
cooldown, the image job queue, and the AI chat mention guard (`mentionLeftToAiChat` plus
`yieldsMention`).

- `ship.ts` (pure): `shipPercent` is SHA-256 of a constant salt and the two IDs in sorted order,
  so a pair gets the same result in either order, forever. 0 and 100 have `shipOdds` per thousand
  each, the rest is uniform over 1-99; a user with themselves is `selfShipPercent`. Never change the
  salt or the mapping: players remember their results (`test/social-ship.test.ts` pins golden
  values). `blendNames` joins the first half of one name and the second half of the other by
  graphemes (`Intl.Segmenter`), never splitting a written unit the segmenter leaves in
  two (`splitsUnit`: a Thai or Lao leading vowel, a virama's joined consonant, a vowel sign), `shipVerdict` picks a band's line by the pair hash.
- `ui/names.ts` (shared, see `src/features/ui/AGENTS.md`): `cleanDisplayName` (one line, no
  invisible or control characters, blank fillers as spaces, `nameGraphemes` long, `someone` when nothing visible is left), `markdownName` (for every
  name in message text: `://`, `](` and `domain.tld/` broken by a zero-width space, then every
  markdown character escaped, `\` and `<` included (Discord's escape rule runs before its mention,
  emoji, timestamp and `<...>` rules, so `\<@1>` shows as text and `<3` still reads `<3`), so no
  link, invite embed, mention markup or formatting; line-start markdown such as `# ` passes, so a template never starts a line with a
  name) and
  `displayNameOf` (nickname, raw API member's `nick` without the bot, global name, username).
- `draw.ts`: SVG rendering, outlined text with the bundled fonts (production has no system fonts,
  so this folder never draws SVG `<text>`; the avatar templates do, for bundled weights only, see
  [image-templates.md](../../../docs/internals/image-templates.md)), `blendAt` (rounds positions for `blendOver`), the heart path, a seeded
  random.
- `coverage.ts`: which names the bundled fonts draw (production has only `assets/fonts`).
  `fontCodePoints` reads a font's `cmap`; `drawableName` keeps a name whose every grapheme draws,
  drops undrawable emoji (ZWJ families, flags, skin tones, keycaps: the monochrome Noto Emoji
  breaks them apart) and leaves off a name with any other undrawable grapheme (a script no
  bundled face has: dropping letters would garble it). `cardName` applies it with the bundled
  fonts, `scriptFontFiles` (`imaging/fonts.ts`) included: Noto Sans for CJK (the SC and KR
  subsets), Arabic, Hebrew, Thai, Lao, Khmer, Myanmar, the Indic scripts, Armenian, Georgian and
  Ethiopic. Text on a card uses `labelFont` or `plainFont` (`draw.ts`), bundled families and weights
  only; `test/social-coverage.test.ts` checks every verdict and popped word draws. Check how a
  change looks as the image renders it (the `FONTCONFIG_FILE` check in
  `src/features/imaging/AGENTS.md`).
- `ship-card.ts`: the card, one still frame through `encodeDrawn`. The verdict is one line.
- `actions.ts`: `actionNames` (also the `?act` aliases: check a new one against every command
  name and alias, `test/command-names.test.ts` refuses a clash), each action's words and kind, and
  the cast: a kind action done to yourself is done to you by the bot, a rough one you do to
  yourself; one done to the bot gets its reply.
- Animation toolkit: `anim.ts` (keyframe `track`s with easing, `bump`, `wiggle`; time runs 0 to
  1 over a loop and every track ends where it starts), `sprites.ts` (original SVG props: hands,
  fist, mallet, feather, jaws, hearts, bursts, arms), `stage.ts` (`ActionScene` and `drawScene`:
  avatars as ringed discs posed per frame, SVG behind and in front, popping words) and
  `scenes.ts` (one declarative scene per action, `renderAction` with `actionLadder`). A new
  action is an entry in `actions.ts` and a scene; render it to PNG frames and look at them.
- Sizes: 360 x 220 at scale 1, 16-24 frames of 50-80 ms, name tags under the avatars (`cardName`,
  left off when undrawable) and popped words kept inside the edges by `drawScene`. Encoding is most
  of a render (drawing all frames takes about 0.1 s), so the first rung already encodes at effort 2
  without dithering (dithering also speckled the avatars). A render takes about 0.4-0.5 s on an
  idle machine; keep a new action near that, and look at its frames.
- `counts.ts`: the `social_actions` table (server, actor, target, action, count, updated at),
  in `guildTables`. `recordAction` is one upsert that adds 1 unless the row was counted within
  `socialLimits.countCooldownMs` (not farmable with the image cooldown alone), then the count.
  `countedSides` (in `discord.ts`) counts only between current members (a member object was
  found for both) and never to a bot, Tincazz included; a self-action counts to the actor, also
  when the bot stands in. `pairCounts` reads both ways for `/act stats`. The members reconcile
  purges counts two ways: `purgeMemberActions` next to `purgeWallet` for members with a wallet,
  and `staleActionUsers` for wallet-less users missing from the roster whose newest count is older
  than the grace period, stalest first, each confirmed absent (Unknown Member, or Unknown User for
  a deleted account) first and still stale inside the purge transaction. `purgesPerRun` caps
  purges, `lookupsPerRun` (larger) caps REST lookups, and `failedLookupsPerRun` failed lookups in all end the run (a failed one
  is skipped, so users whose lookup always fails hold back the rest only when that many sit in
  front). Users behind
  wait only while more than `lookupsPerRun` stale users Discord still has (missing from a partial
  roster) sit in front of them, which is accepted. A wallet-less member who comes back after that starts from zero.
- `discord.ts`: parties (id, name, avatar) from users and members, `produceShip` and
  `produceAction` (both avatars through `producePairImage`; with an `ActionCounter`, counted after
  the GIF is made, never in a DM or a server without the bot) and the message text.

Text sent with an image names people in bold, never as mentions.
