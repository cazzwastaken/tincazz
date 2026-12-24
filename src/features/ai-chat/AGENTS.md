# ai-chat: answers when the bot is @-mentioned

A short LLM answer to a direct @-mention (or a reply to one of its answers, which continues the
conversation), through an OpenAI-compatible provider (Refuseless) with plain `fetch` and a
zod-checked response. Memory is one chain of stored turns, not a per-channel history. The feature
is fully off without `REFUSELESS_API_KEY`, and each server opts in with `/settings aichat`.

- `config.ts`: model id, prices, limits, search settings and the prompt, which is deliberately
  small: `basePrompt` (an AI assistant in a Discord bot, never sexual content involving minors),
  `formatPrompt` (the Discord rules the bot's code depends on: markdown, the `EMBED:` line, the
  2000-character message, the scene being data) and `serverPromptIntro`. Persona, tone and topics
  belong to each server's own instructions (`guild_settings.ai_chat_prompt`, set with
  `/settings aichat prompt`, up to `maxPromptChars`), appended after the fixed rules and the
  command list, so the fixed part stays a cacheable prefix. The model is uncensored, so the base
  rule and the staff's prompt are the only safety layers: do not add persona or topic rules back
  into `basePrompt` or `formatPrompt`. `maxTokens` covers the model's own reasoning tokens, so a
  cap below ~1000 cuts longer answers off, and a question about a few KB of attached code needs
  well above 4000 (at 4000 one came back empty twice, most likely reasoning up to the cap). A
  keyword-triggered search sends the question itself, so `planSearch` skips it for a question
  over `search.maxAutoQuestionChars` or with a code block, and every query is one line of at most
  `search.maxQueryChars`.
- `cost.ts`, `budget.ts`: money is integer pico-USD (price in micro-USD per million tokens times
  tokens). A call reserves its worst case under the daily cap, then settles to the `usage` the
  response reports (reasoning tokens bill as completion). A provider error or a connection failure
  releases the reservation; a timeout or a response without `usage` keeps it. The budget is global per UTC day
  (table `ai_chat_budget`, no `guild_id`, so it is not in `guildTables`), and the "out of budget"
  reply is claimed once a day in the same table; once it is out, `reserve` refuses for the rest
  of the day, so the bot never starts answering again after saying it is done.
- `mention.ts` (a mention is the literal `<@id>` in the content, so `@everyone` and role mentions
  never count; `preflight.ts` also takes a reply to a remembered answer, which is a follow-up; never
  `mentions.repliedUser`, which Discord sets for a reply to any bot message), `request.ts` (messages:
  the system prompt with the scene appended, then the stored turns as a user/assistant exchange,
  then the question, preceded by the search results as untrusted data in the same user message; zod response, reasoning-block
  stripping), `provider.ts` (`askModel`: one fetch, a result union that never carries a body),
  `limits.ts` (per-user cooldown and global per-minute window, in memory; a held-back mention gets
  no reply, only `aiChat.heldReaction`, once per user per `heldNoticeMs` (`limits.held`) and only
  with Add Reactions).
- System message order (`request.ts` `systemMessage`, which `promptBytes` measures, so what is
  reserved is what is sent): base+format, the command list (`commands.ts`, sorted so it is byte
  stable; listener and menu build it once per command store in `deps.ts`, and only commands with a
  slash form are listed), the server's instructions, call-specific instructions, the scene.
- `deps.ts` (`createAiChatDeps`) builds `AiChatDeps` from the container for the listener, the menu
  and the buttons. `isCommand` counts only commands with a `messageRun`: a slash-only command must
  never swallow "@bot explain ...": `/explain` is slash-only, so "@bot explain this code" is still a question.
  `yieldsMention` marks image commands (category `image`): after a mention they are a question
  (their names and aliases, `pet`, `meme`, `reverse`, `slow`, start questions), and the command
  stands aside itself through `mentionLeftToAiChat` only when `aiChatTakesMention`. They stay
  commands for everything else: the off notice and a `?pet` reply to an answer.
- `context.ts`: `formatScene` builds the "Where/Who/When" block appended to the system message
  (server, channel, thread, asker, send time). It is data, so names are one line and cut short.
- `history.ts`: `recordTurn` (one row per answer, keyed by the answer's message ID, with the answer
  it replied to as `parent_id`), `loadHistory` (walks that chain back, newest turns that fit
  `aiChat.memory.maxTokens`, at most `maxTurns`, empty for a message it does not know), `isTurn`, `pruneTurns`, `latestTurn` (the asker's own newest turn in that channel within
  `aiChat.memory.followUpWindowMs`: `respond.ts` continues it for a mention that replies to nothing,
  never for a given question or `historyId`; index `ai_chat_turns_asker_idx`).
  Both reads take a `TurnScope` (server, `now`): a turn past `aiChat.memory.ttlMs` or from another
  server does not exist for them. Expired rows are deleted on the next answer (`recordTurn`) and hourly by the `ai-chat-prune`
  job (`job.ts`, registered in the ready listener), so retention holds when the bot is quiet. Table
  `ai_chat_turns`, in `guildTables`.
- `search.ts`: the optional web search through our own SearXNG container (`SEARXNG_URL`, the `searxng` service in
  `docker-compose.yml` with its JSON format enabled by an inline config; no key, no quota). `shouldSearch` gates it to
  questions that name a source or ask about something recent, so a plain question costs no query;
  the four top results, titles and URLs, go in front of the question, never in the system message, and their
  bytes are reserved with the rest of the prompt. `preflight.ts` checks `budgetState` first, so a day
  that is out of budget spends no search either. A failed search is logged by kind and the answer runs
  without it.
- `pages.ts`: opening pages for the model, an SSRF boundary (see "Opening pages" in
  `docs/ai-chat.md`). `isPublicIp`, `checkPageUrl` (no network: scheme, default port, credentials,
  IP literals, local names), `guardedLookup` (the `lookup` of `http.request`: every resolved address
  must be public, any shape `all: true` asks for), `createTransport` (`agent: false`, one socket per
  request), `fetchPage` (manual redirects, each hop rechecked, one shared deadline, content type
  and encoding checks, a byte cap, `extractReadable` for HTML, `thin` pages dropped) and
  `fetchPages` (links in the question all kept, the first `keepResults` result pages that worked).
  `prompt-context.ts` `webContext`/`pagesContext` put the text after the search results; both are on only
  when `SEARXNG_URL` is set, and a failed page logs its kind and count, never the URL. Tests replace
  `runtime.pageTransport`, so no test opens a connection.
- `extract.ts`, `extract-child.ts`: a page is untrusted and the bot has one thread, so linkedom and
  Readability run in a child process (one per page, one at a time, empty env) with a deadline and a
  heap limit; past either, `stripTags` reads the page. Not a worker thread: its heap limit can abort
  the bot. Never bound Readability shape by shape; keep the bot's own work linear. The child has no
  relative runtime imports (Node runs the `.ts` in tests).
- Reply context (`prompt-context.ts` `fetchQuoted`, `quotedBlock`): a mention that replies to a message
  that is not a remembered turn gets that message (`Message#fetchReference`) as a data block right
  before the question (`PromptInput.quoted`); `wantsVerification` ("fact check this") searches its
  text when `searchableText` allows (short, no code block, as for `planSearch`), and its links are opened. The stored question carries a short excerpt. Every posted reply,
  failures included, is recorded as a turn (answer = the failure line), so a reply to an error
  continues. A search that finds nothing re-asks with `searchFailedInstruction` instead of giving up.
- Model-requested search (`respond.ts`, `parseSearchRequest`, `searchInstruction` in `config.ts`):
  when a backend exists and the keyword gate found nothing, the system message (after the base
  prompt, so the cached prefix stays stable) tells the model it may answer with exactly
  `SEARCH: <query>`. The first call is settled, the query is searched (only while `budgetState` is
  open), and a second call (own `reserve`) gets the results without the offer. A `SEARCH:` line is
  never posted or remembered, a failed or empty search or a second request ends in
  `replies.notFound` (not remembered). The instruction is for knowledge gaps only, never a hard limit.
- Channel context (`channel-context.ts`): a per-server opt-in (`/settings aichat context`,
  `guild_settings.ai_chat_channel_context`). Only a question `wantsChannelContext` matches fetches the
  25 messages before it, as a data block (other bots, webhooks, system messages left out), never
  stored. It sends other members' text to the provider: keep it opt-in and gated, and only for an
  asker who can read the history themselves (`askerCanRead`). The keyword gates (`gate` in
  `preflight.ts`) read the person's own words: a bot-written `options.question` (the menu, Shorter)
  triggers none of them unless `gateQuestion` is given (`ownWords` strips the stored
  `[replying to ...]` excerpt). Text put inside a `"""` block goes through `defang`.
- `answerMention(message, deps, options)` returns an `AnswerOutcome` (`answered`, or `skipped` with
  a `SkipReason`) so an interaction can say why nothing was posted. `AnswerOptions` lets a menu or
  button supply the question (`question`), the history to start from (`historyId`), what to
  remember (`store`), a larger quote (`quotedMaxChars`), `viaInteraction` (no channel permission
  check) and `keepOnFailure` (a failure is not posted over the answer being replaced).
  `interactionAsMessage` presents an interaction as the message the path reads.
- `menu.ts` (`/explain message:<link or ID>`, the `explain` command): only messages of the channel
  it is used in, and member and bot need View Channel and Read Message History (a member without
  them gets the missing-message reply). Local checks, a public defer, then the fetch; a later
  refusal deletes the placeholder and answers privately. Slash, not a message context menu:
  Discord allows 15 of those per app (`test/install-types.test.ts`).
- `answer-buttons.ts` / `buttons.ts` / `custom-ids.ts`: Regenerate and Shorter under every
  answer (`aichat:redo`, `aichat:short`; the turn is looked up from the message ID, so the
  custom ID carries nothing). Only the asker (`ai_chat_turns.user_id`) can press, in the same
  server and time to live. The answer is edited with `Message#edit` (not an interaction edit,
  which cannot clear `SuppressEmbeds`), and `editPayload` resets content, embeds, files,
  attachments and components and always sends the flags (`/explain`'s interaction edit relies on
  it to keep a plain answer's link previews off). `recordTurn` upserts, so a regenerated answer replaces its turn.
- `images.ts`: `messagePictures` picks a message's pictures (png/jpeg/webp/gif attachments, then
  link previews by their Discord proxy URL, then non-Lottie stickers), allowlisted hosts only
  (`imaging` `checkUrl`); up to three of the question's and the replied-to message's go to the
  model, always (there is no switch). `vision.ts` `inlinePictures` downloads each (`imaging`
  `downloadBytes`, `runtime.fileFetch ?? runtime.fetch`, after the `budgetState` check), sniffs the
  bytes, decodes with `limitInputPixels` (first frame only) and sends a JPEG of at most
  `aiChat.vision.maxSide` as a `data:` URL, so the provider never fetches from Discord. A failure
  only drops that picture. Each reserves `aiChat.vision.tokensPerImage` and none is stored. `respond.ts` `ask` retries once without them
  when the provider answers a request with pictures with a 4xx other than 429, so a model without
  image support still answers; the prompt then carries a count of the pictures it could not see.
  `unreadableNote` names the attachments the model was not given (the asker's own and the
  replied-to message's) as `PromptInput.note`.
- `attachments.ts`: text and code files attached to the question or the replied-to message.
  `isReadableName` (the last extension on an allowlist in `aiChat.files`, never an archive, Office
  document, PDF, SVG or HTML: refusing to open containers is the zip-bomb defence), `decodeText`
  (strict UTF-8, BOM dropped, a NUL means binary, cut with a visible marker), `readAttachments`
  (Discord CDN only through `checkUrl`, `imaging` `downloadBytes` with the byte cap on the decoded
  body, a timeout per file, at most `maxFiles`, `maxChars` in all; any failure only puts the name in
  `skipped`; downloads use `runtime.fileFetch ?? runtime.fetch`, so tests never open a connection)
  and `attachmentsBlock` (an untrusted data block through `defang`, `PromptInput.files`, reserved
  by `promptBytes`). `respond.ts` reads them after the `budgetState` check, under typing; file text
  is never stored or logged and the system message never carries it. A mention with only an
  attachment asks `aiChat.defaultAttachmentQuestion`. Regenerate re-reads the original message's
  files (`answer-buttons.ts`, via the answer's reply reference); Shorter does not.
- `@bot help ...`: the framework runs it as the `help` command, so `respond.ts` and
  `HelpCommand.messageRun` both ask `features/help` `mentionHelpRest` and `helpClaimsMention`: it
  is the command only when nothing follows or one help topic does ("@bot help me with this code"
  is a question, and the command stays silent for it only when `aiChatTakesMention`, i.e. AI chat is on for that
  channel, so nobody is left without a reply). Other commands still win the mention.
- Answers past 4096 characters go out as `answer.md` (`fileReplyOptions`, needs Attach Files,
  falling back to a cut embed, then a plain message); `cleanAnswer` cuts at `maxFileChars`.
- `respond.ts` only remembers a real answer the bot posted (the reply's message ID), never
  a failure reply. A reply to an answer is recognised by `isTurn` alone (same server, in time), a reference that is not a plain reply
  (a forward) is ignored, and a follow-up that starts with the command prefix is left to the command.
- Streaming (always on in production, `runtime.stream`; tests leave it off unless they set it): `askModel` asks for
  `stream: true` with `stream_options.include_usage`, reads an event stream with `stream.ts`
  `readStream` (byte cap sized for `maxTokens` one token per chunk, error events, split UTF-8; a
  stream without `[DONE]` or a finish reason is cut off and returns undefined) or plain JSON when the provider sends that,
  and retries once without streaming on a 4xx other than 429 (`diag.streamRefused`; a refusal of
  something else fails again and is reported as before). `progress.ts` `visibleProgress` never
  shows reasoning, a `SEARCH:` line or what could become one; `createProgress` posts the reply once
  there is text, edits it at most every `aiChat.stream.editMs` with at most one step pending
  (it shows the newest text, so no backlog), and `finish` waits for that step before replacing
  the reply; it reports `posted: false` when nothing was posted, and `respond.ts` then posts the
  answer itself (so a short answer is never posted twice). A refused stream or one without usage sets `runtime.streamOff` (plain requests until
  restart). `keepOnFailure` paths (buttons, edits) never stream.
- `question-events.ts`: a turn stores its question message (`question_id`, set on insert only, so a
  regenerated answer keeps it; null for an interaction). `forgetDeletedQuestions` deletes the
  turns and the bot's answers of deleted questions (single and bulk deletes; the message log
  ignores the bot's own messages). `answerEditedQuestion` asks an edited question again within
  `aiChat.editWindowMs`, in place (`keepOnFailure`, the cooldown applies), only when its words
  changed (`ownWords`), never for someone else's message. A question deleted while it is being
  answered has no turn yet: `taken-back.ts` tracks questions being answered (in memory), the
  delete marks them, and `respond.ts` deletes the answer once posted and records nothing. An
  edit made while the first answer is still being written is not answered again.
- The reasoning-effort field is not sent (unverified support); see `config.ts`.
- `store.ts`: the per-server setting (off by default; the allowlist of channels, where an empty
  list means every channel; the bypass role, `guild_settings.ai_chat_bypass_role_id`, whose members
  are answered outside the list; `aiChatAllowed`, which every entry point calls with the asker:
  `respond.ts` (`askerRoles ?? member`, so an interaction's raw member still counts),
  `aiChatTakesMention` (so help and AI chat agree on "@bot help me ...") and `menu.ts`; unknown
  roles count as not having it, nothing is fetched; when the server has it off, `preflight.ts`
  `sendDisabledNotice` replies to a message that starts with the mention (`startsWithMention`; never an interaction, a given question, an
  edited question or "@bot help ...", which the help command answers) that
  AI chat is off: how to turn it on for Manage Server, "ask an admin" for others. A message reply
  cannot be ephemeral, so it deletes itself after `aiChat.disabledNotice.deleteAfterMs` and
  `limits.disabled` allows one per person per server per `perUserMs` and one per channel per
  `perChannelMs`; a channel off the allowlist
  stays silent), `settings-command.ts` (`/settings aichat`), and
  `runtime.ts` (`container.aiChat`: key, model, cap, fetch, limits and the optional search key;
  unset without `REFUSELESS_API_KEY`, which turns the feature fully off). A deleted channel is removed in
  `channel-delete.ts`, a deleted bypass role in `role-delete.ts`.
- `preflight.ts` checks the bot can post (Send Messages or Send Messages in Threads, and Read
  Message History) before reserving, so a channel it cannot answer in costs nothing. Every reply
  goes through `replyOptions`: no pings, no link embeds, `failIfNotExists: false`. An answer starting with
  `EMBED: <title>`, or over `maxReplyChars`, goes through `embedReplyOptions` instead (`format.ts`,
  `planReply`; no `SuppressEmbeds` flag, or the embed would be hidden), and `cleanAnswer` cuts at
  `maxAnswerChars` (4096, the embed description limit). The prompt asks for Discord markdown and no
  tables. `planSearch` (`search.ts`) turns "search for x" into the query `x`, or lets the model
  write it (`searchRequestedInstruction`) when the request names nothing. An answer that
  ended at the token cap (`finish_reason: length`) gets a trailing `…`.
- Config log: `ai_chat_toggled`, `ai_chat_channel_added/removed`, `ai_chat_bypass_role_set/cleared`, `ai_chat_context_toggled` and
  `ai_chat_prompt_changed` (its length only, never the text).
- Mod log (`logMod`): `ai_chat_failed` (provider
  error, network, timeout, empty or unreadable answer, reply not posted, budget spent). Failures
  are throttled per server and reason by `limits.alert` (`aiChat.alertCooldownMs`, one minute) and
  carry `AiChatDetail` (attempts, in-flight count, timing, finish reason, provider error code and
  request ID, tokens; never text or a body). `respond.ts` `ask` makes up to `aiChat.maxAttempts`
  calls: a 429, 5xx, dropped connection or unreadable body is retried after `retryDelayMs`, an empty
  answer is retried with `conciseInstruction`; a timeout is not. Only the last failure is alerted.
- Never log message text, the API key or a provider response body; a search logs its failure kind
  or HTTP status only.

## Where to change things

Prices or the model: `config.ts` and `test/ai-chat-cost.test.ts`. Memory caps and retention:
`aiChat.memory` in `config.ts`.
