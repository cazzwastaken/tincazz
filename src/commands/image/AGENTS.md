# commands/image: image commands

- `?bubble` / `/bubble` (also the "Bubble message" message context menu) and `?caption` /
  `/caption` (also the "Caption message" context menu, which asks for the text in a modal).
- `?quote` / `/quote` (also the "Quote message" context menu) turns a real message's text into a
  mock inspirational quote GIF (never free text). `theme` (`?quote sunset`) picks a look and
  `chain` (`?quote chain:3`) adds the replies above it as a conversation card; the menu uses the
  default theme and no chain. Where the bot can fetch the message again, the reply carries the
  Next / Surprise me restyle buttons (`interaction-handlers/quote-restyle.ts`). Player guide:
  `docs/quotes.md`.
- `?greentext` / `?gt` / `/greentext` (also "Greentext message") puts text next to an image or
  avatar in an anonymous imageboard GIF.
- `?gif` / `/gif` (also the "Convert to GIF" message context menu) converts an image to a GIF.
- `?avatar` / `?av` / `/avatar` (also the "Avatar" user context menu) sends a user's avatar as a
  GIF.
- `?effect <name> [value]` / `/effect` applies one of the effects in
  `features/imaging/effect-registry.ts`; every effect name is also a prefix alias (`?deepfry`,
  `?tint blue`...), and the invoked alias picks the effect. `/effect` autocompletes `effect` and
  `value` (`autocompleteRun`, which runs without preconditions, so in DMs too) and re-checks both in
  `chatInputRun`. Discord sends the typed text when no suggestion is clicked, so a label or a
  suggestion's name as shown also works (`resolveEffectName`, `valueTextOf`). With no source
  `/effect` shows the usage; an explicit `user` uses that user's avatar. A new effect needs no
  change here (see `features/imaging/AGENTS.md`).
- `?pipe` / `?chain` / `/pipe` chains up to `maxPipeSteps` (5) of those effects as one image job
  (`features/imaging/pipe.ts`): `?pipe deepfry > swirl 5 > speed [link | @user]`, sources as
  `?effect`. The prefix form takes the sources out before splitting the pipe, glued to a separator
  or not (a mention's or wrapped link's `>` is not a separator, `parsePipeArgs`). `/pipe` has one `effects`
  text option; its autocomplete (`pipeChoices`) completes the last step and keeps the earlier ones
  as `pipeText` writes them, and a choice's name is its value, since Discord leaves the name in the
  box when one is picked. `chatInputRun` parses the option again (`parsePipeChain`); every error
  names its step. A new effect needs no change here either.
- `?motivate` / `/motivate` (demotivational poster) and `?meme` / `/meme` (top and bottom text) take
  `<top> | <bottom>`.
- `?petpet` / `?pet` / `?pat` / `/petpet` (also the "Pet" user context menu) pets an avatar or
  image. A prefix reply pets the replied message's author unless the message has an image.
  `?hand` / `/hand` (`hand.ts`) is the same command with the cartoon hand (`hand: 'cartoon'`): it
  extends `PetpetCommand`, overriding the hand, usage and registration (no user menu).
- `?ship` / `/ship` (also the "Ship" user context menu) ships two people on a card (logic in
  `features/social`, player guide `docs/social.md`).
- `/act <action> user:` / `?act <action> @user`, and every action name as a prefix alias (`?hug`,
  `?bonk`...; the invoked alias picks the action): an animated GIF of the two avatars. A prefix
  reply targets the replied message's author. `pat` is `?petpet`'s, not an action. Counted only in
  a server with the bot (`botMissing` for slash); `/act stats` / `?act stats` read the counts.
- Avatar templates (`features/imaging/templates/`, player guide `docs/templates.md`):
  `?triggered` / `/triggered`, `?wanted` / `/wanted`, `?jail` / `/jail`, `?rip` / `/rip`,
  `?watermark <style>` / `/watermark` (every style is also a prefix alias, `?ifunny`, picked by
  the invoked alias like effects) and `?frame <style>` / `/frame` (frame styles are not aliases).
  They default to the invoker's avatar and follow petpet's precedence (attachment or link, user,
  reply image else its author, you) through `runSlashTemplate` / `runPrefixTemplate`, which also
  resolve the subject's name. No context menus: the six commands keep the user menus free.
  `test/command-names.test.ts` fails when a new alias takes a word another command already has.

All image processing is in `src/features/imaging/` (see its AGENTS.md). Shared by the commands:

- **Slash source options** come from `addImageSourceOptions` (`image`, `url`, `user`),
  `addAvatarSourceOptions` (`user`, `image`, `url`), `addImageUrlOptions` and
  `addAvatarUserOption` (`slash-options.ts`); `interactionInputs` reads them by those names.
  `test/image-command-registration.test.ts` snapshots what every image command registers: a
  changed option order or description fails it, so update the snapshot only for a meant change.
- **Prefix forms** run through `runPrefixImage` (`features/imaging/prefix-command.ts`, imported
  directly, not from the index): guard, Attach Files check, `parse`, `inputs`, "typing...",
  `produce`, then the file or an error or usage card. A command gives only those steps. `parse`
  returns `{ error: 'usage' }` for the usage card or `{ reject }` for an error card, and may throw
  an `ImagingError`; `inputs` returns `{ error }` (`null`: usage). `?caption` and `?bubble` give no
  `inputs` and resolve the source in `produce`, with "typing..." already showing.
- **Hand-written prefix forms**, each starting with `prefixImageGuard`: `?greentext` (no usage
  card: a missing text is an error), `?act` (`stats` answers a card and needs no Attach Files)
  and the six templates (`runPrefixTemplate`).
- **Cooldown**: every command sets `cooldownDelay: limits.cooldownMs`, and wraps the body of its
  `chatInputRun`, `contextMenuRun` and hand-written `messageRun` in `imageCooldown`, so only a run
  that started an image job uses the cooldown up (`runPrefixImage` wraps itself; rules in
  `features/imaging/AGENTS.md`, "Cooldown").
- **The guard** (`prefixImageGuard`) returns early outside a guild, and when the command was
  invoked by mentioning the bot where AI chat takes the mention (`mentionLeftToAiChat` from
  `features/ai-chat`, as `help` does for "@bot help me ..."): the names and aliases are common
  words, so "@bot pet names?" is a question. AI chat answers it through `yieldsMention` (the
  `image` category), and the message command denied reply stays quiet for it. A new image command
  in this folder gets both by its category plus that guard.
