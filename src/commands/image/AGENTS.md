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

All image processing is in `src/features/imaging/` (see its AGENTS.md). The image commands'
`messageRun` returns early outside a guild.
