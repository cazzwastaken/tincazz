# ai-chat: answers when the bot is @-mentioned

A short LLM answer to a direct @-mention (or a reply to one of its answers, which continues the
conversation), through an OpenAI-compatible provider (Refuseless) with plain `fetch` and a
zod-checked response. Memory is one chain of stored turns, not a per-channel history. The feature
is fully off without `REFUSELESS_API_KEY`, and each server opts in with `/settings aichat`.

How an answer is posted (plain, embed, file), streaming, web search, opening pages, pictures and
attached files are in [docs/internals/ai-chat.md](../../../docs/internals/ai-chat.md): read it
before changing `format.ts`, `reply-options.ts`, `edit.ts`, `progress.ts`, `stream.ts`,
`search.ts`, `pages.ts`, `extract.ts`, `images.ts`, `vision.ts` or `attachments.ts`.

## Rules

- Never log message text, the API key or a provider response body; a search logs its failure kind
  or HTTP status only, a failed page its kind and count, never the URL.
- `pages.ts` is an SSRF boundary (see "Opening pages" in `docs/ai-chat.md`): nothing else fetches
  a URL from a message or a search result.
- The model is uncensored, so `basePrompt` and the staff's prompt are the only safety layers: do
  not add persona or topic rules back into `basePrompt` or `formatPrompt`.
- Text from a member, a page or a file is data: it goes in the user message, inside a `"""` block
  through `defang`, never in the system message (the server's own instructions are the exception,
  also through `defang`).
- A pasted code block or a long message never reaches a search engine (`searchableText`).
- Channel context sends other members' text to the provider: keep it opt-in and gated.
- Server lookups only read, are opt-in, and never return moderation data (warnings, timeouts, bans,
  notes) or a channel the readers of the answer cannot see (`mayNameChannel`): the answer is
  public. Their results go in `tool` messages as JSON, never in the system message.
- What is reserved is what is sent: anything added to the prompt is added to `promptBytes`.

## Files

- `config.ts`: model id, prices, limits, search settings and the prompt, which is deliberately
  small: `basePrompt` (an AI assistant in a Discord bot, never sexual content involving minors),
  `formatPrompt` (the Discord rules the bot's code depends on: markdown, the `EMBED:` line, the
  2000-character message, the scene being data) and `serverPromptIntro`. Persona, tone and topics
  belong to each server's own instructions (`guild_settings.ai_chat_prompt`, set with
  `/settings aichat prompt`, up to `maxPromptChars`), appended after the fixed rules and the
  command list, so the fixed part stays a cacheable prefix. `maxTokens` covers the model's own
  reasoning tokens, so a cap below ~1000 cuts longer answers off, and a question about a few KB
  of attached code needs well above 4000 (at 4000 one came back empty twice, most likely
  reasoning up to the cap). The reasoning-effort field is not sent (unverified support).
- `types.ts`: the shapes the path reads, with no runtime code: `AiChatMessage`, `QuotedMessage`,
  `AiChatDeps`, `SkipReason`, `AnswerOptions`.
- `cost.ts`, `budget.ts`: money is integer pico-USD (price in micro-USD per million tokens times
  tokens). A call reserves its worst case under the daily cap (`worstCaseCostPico`: the prompt's
  bytes as input tokens plus `maxTokens` of output), then settles to the `usage` the response
  reports (reasoning tokens bill as completion). A provider error or a connection that never
  answered releases the reservation; a timeout, a body that is unreadable or breaks off after a
  200, or a response without `usage` keeps it.
  The budget is global per UTC day (table `ai_chat_budget`, no `guild_id`, so it is not in
  `guildTables`), and the "out of budget" reply is claimed once a day in the same table; once it
  is out, `reserve` refuses for the rest of the day, so the bot never starts answering again
  after saying it is done.
- `mention.ts`: a mention is the literal `<@id>` in the content, so `@everyone` and role mentions
  never count. Never use `mentions.repliedUser`, which Discord sets for a reply to any bot
  message.
- `preflight.ts` (`preflight`): everything decided before the model is asked, in order: whether
  this is a question for the bot (a mention, or a reply to a remembered answer, recognised by
  `isTurn` alone; a reference that is not a plain reply, such as a forward, is ignored, and a
  follow-up that starts with the command prefix is left to the command), the honeypot, the
  server's setting, the bot's permissions (Send Messages or Send Messages in Threads, and Read
  Message History, so a channel it cannot answer in costs nothing), the limits and
  `budgetState`. It returns a `SkipReason` or a `Preflight` (question, `parentId`, `gate`,
  `alert`). `canEmbed`, `canAttach` and `askerCanRead` are here too.
- `request.ts`: the messages (the system message, then the stored turns as a user/assistant
  exchange, then one user message: search results and pages, channel block, quoted message,
  files, note, question), the zod response and `cleanAnswer`. System message order
  (`systemMessage`, which `promptBytes` measures): base+format, the command list (`commands.ts`,
  sorted so it is byte stable; built once per command store in `deps.ts`, and only commands with
  a slash form are listed), the server's instructions, call-specific instructions, the scene.
- `provider.ts` (`askModel`): one fetch, a result union that never carries a body.
- `limits.ts`: per-user cooldown and global per-minute window, in memory. A held-back mention
  gets no reply, only `aiChat.heldReaction`, once per user per `heldNoticeMs` (`limits.held`) and
  only with Add Reactions.
- `deps.ts` (`createAiChatDeps`) builds `AiChatDeps` from the container for the listener, the menu
  and the buttons. `isCommand` counts only commands with a `messageRun`: `/explain` is slash-only,
  so "@bot explain this code" is still a question. `yieldsMention` marks image commands (category
  `image`): after a mention they are a question (their names and aliases, `pet`, `meme`,
  `reverse`, `slow`, start questions), and the command stands aside itself through
  `mentionLeftToAiChat` only when `aiChatTakesMention`. They stay commands for everything else:
  the off notice and a `?pet` reply to an answer.
- `context.ts`: `formatScene` builds the "Where/Who/When" block appended to the system message
  (server, channel, thread, asker, send time). It is data, so names are one line and cut short.
- `history.ts`: `recordTurn` (one row per answer, keyed by the answer's message ID, with the
  answer it replied to as `parent_id`; it upserts, so a regenerated answer replaces its turn),
  `loadHistory` (walks that chain back, newest turns that fit `aiChat.memory.maxTokens`, at most
  `maxTurns`, empty for a message it does not know), `isTurn`, `pruneTurns`, `latestTurn` (the
  asker's own newest turn in that channel within `aiChat.memory.followUpWindowMs`: `preflight.ts`
  continues it for a mention that replies to nothing, never for a given question or `historyId`;
  index `ai_chat_turns_asker_idx`). The reads take a `TurnScope` (server, `now`): a turn past
  `aiChat.memory.ttlMs` or from another server does not exist for them. Expired rows are deleted
  on the next answer (`recordTurn`) and hourly by the `ai-chat-prune` job (`job.ts`, registered
  in the ready listener), so retention holds when the bot is quiet. Table `ai_chat_turns`, in
  `guildTables`.
- `respond.ts` (`answerMention(message, deps, options)`): the path after `preflight`: context,
  the `ask` loop, the reply and the turn. It returns an `AnswerOutcome` (`answered`, or `skipped`
  with a `SkipReason`) so an interaction can say why nothing was posted. `AnswerOptions` lets a
  menu or button supply the question (`question`), the history to start from (`historyId`), what
  to remember (`store`), a larger quote (`quotedMaxChars`), `viaInteraction` (no channel
  permission check) and `keepOnFailure` (a failure is not posted over the answer being replaced).
  `interaction-message.ts` `interactionAsMessage` presents an interaction as the message the path
  reads.
- What is remembered: every reply `respond.ts` posts for a question that reached the model, the
  failure line included (answer = that line), so a reply to an error ("try again") continues.
  Not remembered: a reply that could not be posted, the answer to a question deleted meanwhile,
  the out-of-budget and disabled notices, and a `SEARCH:` line.
- `pages.ts`, `extract.ts`, `extract-child.ts`: opening pages for the model (`isPublicIp`,
  `checkPageUrl`, `guardedLookup`, `fetchPage`, `fetchPages`), with HTML parsed in a child
  process. On only when `SEARXNG_URL` is set. Tests replace `runtime.pageTransport`, so no test
  opens a connection.
- `prompt-context.ts` (`fetchQuoted`, `quotedBlock`, `recentMessagesBlock`, `webContext`,
  `pagesContext`): the data blocks of one prompt. A mention that replies to a message that is not
  a remembered turn gets that message (`Message#fetchReference`) as a data block right before the
  question (`PromptInput.quoted`), and its links are opened. The stored question carries a short
  excerpt.
- `channel-context.ts`: a per-server opt-in (`/settings aichat context`,
  `guild_settings.ai_chat_channel_context`). Only a question `wantsChannelContext` matches fetches
  the 25 messages before it, as a data block (other bots, webhooks, system messages left out),
  never stored, and only for an asker who can read the history themselves (`askerCanRead`).
- `server-lookups.ts` (`lookupTools`, `runLookups`), `server-roster.ts` (the member list, paged
  over REST and kept for `aiChat.lookups.rosterTtlMs`), `tools.ts` (the call shapes): what the
  model may look up in the server, a per-server opt-in (`/settings aichat serverinfo`,
  `guild_settings.ai_chat_server_info`). `respond.ts` `askWithLookups` runs the calls and asks
  again, at most `maxRounds` times, each call reserved and settled on its own. Details:
  "Server lookups" in the internals guide.
- The keyword gates (`gate` in `preflight.ts`: search, verification, channel context) read the
  person's own words: a bot-written `options.question` (the menu, Shorter) triggers none of them
  unless `gateQuestion` is given (`ownWords` strips the stored `[replying to ...]` excerpt).
- `menu.ts` (`/explain message:<link or ID>`, the `explain` command): only messages of the channel
  it is used in, and member and bot need View Channel and Read Message History (a member without
  them gets the missing-message reply). Local checks, a public defer, then the fetch; a later
  refusal deletes the placeholder and answers privately. Slash, not a message context menu:
  Discord allows 15 of those per app (`test/install-types.test.ts`).
- `answer-buttons.ts` / `buttons.ts` / `custom-ids.ts`: Regenerate and Shorter under every
  answer (`aichat:redo`, `aichat:short`; the turn is looked up from the message ID, so the
  custom ID carries nothing). Only the asker (`ai_chat_turns.user_id`) can press, in the same
  server and time to live.
- `images.ts`, `vision.ts`: up to three pictures of the question and the replied-to message go
  to the model, downloaded and sent inline as `data:` URLs (allowlisted hosts only, through
  `imaging` `checkUrl`), so the provider never fetches from Discord. None is stored.
- `attachments.ts`: text and code files attached to the question or the replied-to message, read
  as an untrusted data block. Only names on the allowlist in `aiChat.files` are opened, never an
  archive, Office document, PDF, SVG or HTML: refusing to open containers is the zip-bomb
  defence. File text is never stored or logged and the system message never carries it.
- Downloads of pictures and files use `runtime.fileFetch ?? runtime.fetch` and happen after the
  `budgetState` check, so tests never open a connection and a day out of budget downloads
  nothing.
- `@bot help ...`: the framework runs it as the `help` command, so `preflight.ts` and
  `HelpCommand.messageRun` both ask `features/help` `mentionHelpRest` and `helpClaimsMention`: it
  is the command only when nothing follows or one help topic does ("@bot help me with this code"
  is a question, and the command stays silent for it only when `aiChatTakesMention`, i.e. AI chat
  is on for that channel, so nobody is left without a reply). Other commands still win the
  mention.
- `question-events.ts`: a turn stores its question message (`question_id`, set on insert only, so a
  regenerated answer keeps it; null for an interaction). `forgetDeletedQuestions` deletes the
  turns and the bot's answers of deleted questions (single and bulk deletes; the message log
  ignores the bot's own messages). `answerEditedQuestion` asks an edited question again within
  `aiChat.editWindowMs`, in place (`keepOnFailure`, the cooldown applies), only when its words
  changed (`ownWords`), never for someone else's message. A question deleted while it is being
  answered has no turn yet: `taken-back.ts` tracks questions being answered (in memory), the
  delete marks them, and `respond.ts` deletes the answer once posted and records nothing. An
  edit made while the first answer is still being written is not answered again.
- `store.ts`: the per-server setting: off by default; the allowlist of channels, where an empty
  list means every channel; the bypass role (`guild_settings.ai_chat_bypass_role_id`), whose
  members are answered outside the list. Every entry point calls `aiChatAllowed` with the asker:
  `preflight.ts` (`askerRoles ?? member`, so an interaction's raw member still counts),
  `aiChatTakesMention` (so help and AI chat agree on "@bot help me ...") and `menu.ts`. Unknown
  roles count as not having it; nothing is fetched.
- The off notice (`preflight.ts` `sendDisabledNotice`): when the server has AI chat off, a message
  that starts with the mention (`startsWithMention`; never an interaction, a given question, an
  edited question or "@bot help ...", which the help command answers) is told so: how to turn it
  on for Manage Server, "ask an admin" for others. A message reply cannot be ephemeral, so it
  deletes itself after `aiChat.disabledNotice.deleteAfterMs`, and `limits.disabled` allows one per
  person per server per `perUserMs` and one per channel per `perChannelMs`. A channel off the
  allowlist stays silent.
- `settings-command.ts`: `/settings aichat`. `cleanup.ts`: a deleted channel leaves the allowlist
  and a deleted bypass role is cleared (`aiChatChannelCleanup`, `aiChatRoleCleanup`).
- `runtime.ts` (`container.aiChat`): key, model, cap, fetch, limits and the optional SearXNG URL
  (`searxngUrl`, from `SEARXNG_URL`; it is a URL, there is no search key). Unset without
  `REFUSELESS_API_KEY`, which turns the feature fully off.

## Logs

- Config log: `ai_chat_toggled`, `ai_chat_channel_added/removed`,
  `ai_chat_bypass_role_set/cleared`, `ai_chat_context_toggled`, `ai_chat_server_info_toggled` and
  `ai_chat_prompt_changed` (its length only, never the text).
- Mod log (`logMod`): `ai_chat_failed` (provider error, network, timeout, empty or unreadable
  answer, reply not posted, budget spent). Failures are throttled per server and reason by
  `limits.alert` (`aiChat.alertCooldownMs`, one minute) and carry `AiChatDetail` (attempts,
  in-flight count, timing, finish reason, provider error code and request ID, tokens; never text
  or a body). `respond.ts` `ask` makes up to `aiChat.maxAttempts` calls: a 429, 5xx, dropped
  connection or unreadable body is retried after `retryDelayMs`, an empty answer is retried with
  `conciseInstruction`; a timeout is not. Each failed call logs
  `AI chat: attempt N failed (...)` (`describeFailure`); only the last failure is alerted.

## Where to change things

Prices or the model: `config.ts` and `test/ai-chat-cost.test.ts`. Memory caps and retention:
`aiChat.memory` in `config.ts`.
