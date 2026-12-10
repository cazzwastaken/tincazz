# ai-chat: answers when the bot is @-mentioned

A short LLM answer to a direct @-mention, through an OpenAI-compatible provider (Refuseless) with
plain `fetch` and a zod-checked response. Stateless: no history. The feature is fully off without
`REFUSELESS_API_KEY`, and each server opts in with `/settings aichat`.

- `config.ts`: model id, prices, limits and the system prompt. The prompt is the only safety
  layer (the model does not refuse), so change it with care.
- `cost.ts`, `budget.ts`: money is integer pico-USD (price in micro-USD per million tokens times
  tokens). A call reserves its worst case under the daily cap, then settles to the `usage` the
  response reports (reasoning tokens bill as completion). A provider error releases the
  reservation; a timeout or a response without `usage` keeps it. The budget is global per UTC day
  (table `ai_chat_budget`, no `guild_id`, so it is not in `guildTables`), and the "out of budget"
  reply is claimed once a day in the same table; once it is out, `reserve` refuses for the rest
  of the day, so the bot never starts answering again after saying it is done.
- `mention.ts` (the trigger is the literal `<@id>` in the content, so `@everyone`, role mentions and
  reply pings never count), `request.ts` (body, zod response, reasoning-block stripping),
  `provider.ts` (`askModel`: one fetch, a result union that never carries a body), `limits.ts`
  (per-user cooldown and global per-minute window, in memory).
- The reasoning-effort field is not sent (unverified support); see `config.ts`.
- `store.ts`: the per-server setting (off by default; the allowlist of channels, where an empty
  list means every channel; `aiChatAllowed`), `settings-command.ts` (`/settings aichat`), and
  `runtime.ts` (`container.aiChat`: key, model, cap, fetch and limits; unset without
  `REFUSELESS_API_KEY`, which turns the feature fully off). A deleted channel is removed in
  `channel-delete.ts`.
- `respond.ts` checks the bot can post (Send Messages or Send Messages in Threads, and Read
  Message History) before reserving, so a channel it cannot answer in costs nothing. Every reply
  goes through `replyOptions`: no pings, no link embeds, `failIfNotExists: false`. An answer that
  ended at the token cap (`finish_reason: length`) gets a trailing `…`.
- Never log message text, the API key or a provider response body.

## Where to change things

Prices or the model: `config.ts` and `test/ai-chat-cost.test.ts`.
