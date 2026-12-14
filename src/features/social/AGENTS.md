# social: /ship

Two-person fun commands. The commands live in `src/commands/image/` (category `image`), so they
get the image commands' rules: `everywhere` with an entry in `utilityCommands`, the image
cooldown, the image job queue, and the AI chat mention guard (`mentionLeftToAiChat` plus
`yieldsMention`).

- `ship.ts` (pure): `shipPercent` is SHA-256 of a constant salt and the two IDs in sorted order,
  so a pair gets the same result in either order, forever. 0 and 100 have `shipOdds` per thousand
  each, the rest is uniform over 1-99; a user with themselves is `selfShipPercent`. Never change the
  salt or the mapping: players remember their results (`test/social-ship.test.ts` pins golden
  values). `blendNames` joins the first half of one name and the second half of the other by
  graphemes (`Intl.Segmenter`), `shipVerdict` picks a band's line by the pair hash.
- `names.ts`: `cleanDisplayName` (one line, no invisible or control characters, `nameGraphemes`
  long), `markdownName` (for message text: markdown escaped, mention syntax broken) and
  `displayNameOf` (nickname, raw API member's `nick` without the bot, global name, username).
- `draw.ts`: SVG rendering, outlined text with the bundled fonts (production has no system fonts:
  never SVG `<text>`), `blendAt` (rounds positions for `blendOver`), the heart path, a seeded
  random.
- `ship-card.ts`: the card, one still frame through `encodeDrawn`.
- `discord.ts`: parties (id, name, avatar) from users and members, `produceShip` (both avatars
  through `producePairImage`) and the message text.

Text sent with an image names people in bold, never as mentions.
