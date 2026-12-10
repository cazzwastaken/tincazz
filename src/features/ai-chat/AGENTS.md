# ai-chat: answers when the bot is @-mentioned

A short LLM answer to a direct @-mention (or a reply to one of its answers, which continues the
conversation), through an OpenAI-compatible provider (Refuseless) with plain `fetch` and a
zod-checked response. Memory is one chain of stored turns, not a per-channel history. The feature
is fully off without `REFUSELESS_API_KEY`, and each server opts in with `/settings aichat`.

- `config.ts`: model id, prices, limits, search settings and the system prompt. The prompt is the
  only safety layer (the model is uncensored and does not refuse), so change it with care: it
  asks for direct, technical answers, allows sensitive topics and keeps only slurs, minors,
  harassment and self-harm. `maxTokens` covers the model's own reasoning tokens, so a cap below
  ~500 leaves most answers empty.
- `cost.ts`, `budget.ts`: money is integer pico-USD (price in micro-USD per million tokens times
  tokens). A call reserves its worst case under the daily cap, then settles to the `usage` the
  response reports (reasoning tokens bill as completion). A provider error releases the
  reservation; a timeout or a response without `usage` keeps it. The budget is global per UTC day
  (table `ai_chat_budget`, no `guild_id`, so it is not in `guildTables`), and the "out of budget"
  reply is claimed once a day in the same table; once it is out, `reserve` refuses for the rest
  of the day, so the bot never starts answering again after saying it is done.
- `mention.ts` (a mention is the literal `<@id>` in the content, so `@everyone` and role mentions
  never count; `respond.ts` also takes a reply whose `mentions.repliedUser` is the bot, which is a
  follow-up), `request.ts` (messages: the system prompt with the scene and search results appended,
  then the stored turns as a user/assistant exchange, then the question; zod response, reasoning-block
  stripping), `provider.ts` (`askModel`: one fetch, a result union that never carries a body),
  `limits.ts` (per-user cooldown and global per-minute window, in memory).
- `context.ts`: `formatScene` builds the "Where/Who/When" block appended to the system message
  (server, channel, thread, asker, send time). It is data, so names are one line and cut short.
- `history.ts`: `recordTurn` (one row per answer, keyed by the answer's message ID, with the answer
  it replied to as `parent_id`), `loadHistory` (walks that chain back, newest turns that fit
  `aiChat.memory.maxTokens`, at most `maxTurns`, empty for a message it does not know), `isTurn`,
  `pruneTurns`. Rows older than `aiChat.memory.ttlMs` go on the next answer. Table
  `ai_chat_turns`, in `guildTables`.
- `search.ts`: the optional Brave web search (`BRAVE_SEARCH_API_KEY`). `shouldSearch` gates it to
  questions that name a source or ask about something recent, so a plain question costs no query;
  the four top results, titles and URLs, are appended to the system message and their bytes are
  reserved with the rest of the prompt. A failed search is logged by kind and the answer runs
  without it.
- `respond.ts` only remembers a real answer the bot actually posted (the reply's message ID), never
  a failure reply. A reply to an answer is recognised by `mentions.repliedUser` or by `isTurn`.
- The reasoning-effort field is not sent (unverified support); see `config.ts`.
- `store.ts`: the per-server setting (off by default; the allowlist of channels, where an empty
  list means every channel; `aiChatAllowed`), `settings-command.ts` (`/settings aichat`), and
  `runtime.ts` (`container.aiChat`: key, model, cap, fetch, limits and the optional search key;
  unset without `REFUSELESS_API_KEY`, which turns the feature fully off). A deleted channel is removed in
  `channel-delete.ts`.
- `respond.ts` checks the bot can post (Send Messages or Send Messages in Threads, and Read
  Message History) before reserving, so a channel it cannot answer in costs nothing. Every reply
  goes through `replyOptions`: no pings, no link embeds, `failIfNotExists: false`. An answer that
  ended at the token cap (`finish_reason: length`) gets a trailing `…`.
- Never log message text, the API key or a provider response body; a search logs its failure kind
  or HTTP status only.

## Where to change things

Prices or the model: `config.ts` and `test/ai-chat-cost.test.ts`. Memory caps and retention:
`aiChat.memory` in `config.ts`.
