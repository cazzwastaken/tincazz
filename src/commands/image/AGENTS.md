# commands/image: image commands

- `?bubble` / `/bubble` (also the "Bubble message" message context menu) and `?caption` /
  `/caption` (also the "Caption message" context menu, which asks for the text in a modal).
- `?quote` / `/quote` (also the "Quote message" context menu) turns a real message's text into a
  mock inspirational quote GIF (never free text).
- `?greentext` / `?gt` / `/greentext` (also "Greentext message") puts text next to an image or
  avatar in an anonymous imageboard GIF.
- `?gif` / `/gif` (also the "Convert to GIF" message context menu) converts an image to a GIF.
- `?avatar` / `?av` / `/avatar` (also the "Avatar" user context menu) sends a user's avatar as a
  GIF.
- `?effect <name>` / `/effect` applies one of the effects in `features/imaging/effects.ts`; every
  effect name is also a prefix alias (`?deepfry`, `?spin`...), and the invoked alias picks the effect.
  With no source `/effect` shows the usage; an explicit `user` uses that user's avatar.
- `?motivate` / `/motivate` (demotivational poster) and `?meme` / `/meme` (top and bottom text) take
  `<top> | <bottom>`.
- `?petpet` / `?pet` / `/petpet` (also the "Pet" user context menu) pets an avatar or image. A prefix
  reply pets the replied message's author unless the message has an image.

All image processing is in `src/features/imaging/` (see its AGENTS.md). The image commands'
`messageRun` returns early outside a guild, and when invoked by mentioning the bot where AI chat
takes the mention (`mentionLeftToAiChat` from `features/ai-chat`, as `help` does for "@bot help
me ..."): their names and aliases are common words, so "@bot pet names?" is a question. AI chat
answers it through `yieldsMention` (the `image` category), and the message command denied reply
stays quiet for it. A new image command in this folder gets both by its category plus that guard.
