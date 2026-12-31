# AI chat: answer format, streaming, search, pages and attachments

Read this before changing how an answer is posted, streamed or searched, or what is opened and
read for a question. Rules in brief:
[ai-chat AGENTS.md](../../src/features/ai-chat/AGENTS.md). What members and operators see:
[AI chat](../ai-chat.md).

## How an answer is posted

The model's text goes through three steps: `cleanAnswer` (`request.ts`), `planReply` (`format.ts`)
and `replyFor` (`respond.ts`), which picks one of the three builders in `reply-options.ts`.

- `cleanAnswer` removes reasoning blocks (an unclosed one drops the rest), trims, and cuts at
  `aiChat.maxFileChars` (20,000), the longest answer that can be attached. An answer that ended at
  the token cap (`finish_reason: length`) gets a trailing `…` in `provider.ts`; one with no text
  left is the `empty` result.
- `planReply` returns a `PlannedReply`. A first line `EMBED: <title>` (any case, spaces tolerated)
  asks for an embed; an `EMBED:` line with nothing after it is plain text. A body over
  `maxReplyChars` (2000) becomes an embed too, and one over `maxAnswerChars` (4096, the embed
  description limit) becomes `file: true`. The title is cut at `maxTitleChars`.
- `replyOptions` (plain): no pings, `SuppressEmbeds` so links do not unfurl,
  `failIfNotExists: false`. Every failure line goes through it too.
- `embedReplyOptions`: no `SuppressEmbeds` flag, or the embed itself would be hidden.
- `fileReplyOptions`: the whole body as `answer.md` (`answerFileName`), with `fileExcerpt` (the
  first `fileExcerptChars`, cut at a paragraph, line or word, an open code fence closed) in the
  message.
- Missing permissions (`canAttach`, `canEmbed` in `preflight.ts`): a file answer without Attach
  Files becomes an embed cut at `maxAnswerChars`; an embed without Embed Links becomes one plain
  message (`plainFallback`: the title in bold, cut at `maxReplyChars`).
- Memory keeps the body only, cut at `maxAnswerChars` (`storedAnswer`).
- An edit goes through `editPayload` (`edit.ts`), which resets content, embeds, files, attachments
  and components and always sends the flags. The buttons edit with `Message#edit`, because an
  interaction edit cannot clear `SuppressEmbeds`; `/explain`'s interaction edit relies on the flags
  being sent to keep a plain answer's link previews off.

## Streaming

Always on in production (`runtime.stream`); tests leave it off unless they set it.

- `askModel` asks for `stream: true` with `stream_options.include_usage` and reads the event stream
  with `stream.ts` `readStream` (a byte cap sized for `maxTokens` at one token per chunk, error
  events, split UTF-8; a stream without `[DONE]` or a finish reason is cut off and returns
  undefined), or plain JSON when the provider sends that.
- A 4xx other than 429 is retried once without streaming (`diag.streamRefused`; a refusal of
  something else fails again and is reported as before).
- A refused stream, or one that ended without usage (`diag.streamWithoutUsage`), sets
  `runtime.streamOff`: plain requests until restart, since without a usage report every streamed
  answer would hold its worst case all day.
- `progress.ts`: `visibleProgress` never shows reasoning, a `SEARCH:` line or what could become
  one. `createProgress` posts the reply once there is text, edits it at most every
  `aiChat.stream.editMs` with at most one step pending (it shows the newest text, so there is no
  backlog), and `finish` waits for that step before replacing the reply. It reports
  `posted: false` when nothing was posted, and `respond.ts` then posts the answer itself, so a
  short answer is never posted twice.
- `keepOnFailure` paths (the buttons, an edited question) never stream.

## Web search

Optional: on only when `SEARXNG_URL` is set (`runtime.searxngUrl`). It is the URL of our own
SearXNG container (the `searxng` service in `docker-compose.yml`, its JSON format enabled by an
inline config); there is no key and no quota. `preflight.ts` checks `budgetState` first, so a day
that is out of budget spends no search either.

### Before the model is asked

- `planSearch` (`search.ts`) reads the keyword gate text (`gate`: the person's own words, see the
  guide). "Search for x" becomes the query `x`; a request that names nothing, or names a code
  block, sets `requested` and the model writes the query (`searchRequestedInstruction`). Otherwise
  `shouldSearch` gates a search to questions that name a source or ask about something recent, so
  a plain question costs no query.
- A keyword-triggered search sends the question itself, so it is skipped for a question over
  `search.maxAutoQuestionChars` or with a code block (`searchableText`): pasted code or a long
  message must never reach public search engines. Every query is one line of at most
  `search.maxQueryChars`.
- `wantsVerification` ("fact check this") searches the text of the replied-to message when
  `searchableText` allows.
- `searchWeb` asks SearXNG; `formatResults` keeps the top `search.maxResults` (4), titles and URLs,
  at most `search.maxChars`. `prompt-context.ts` `webContext` puts them in front of the question
  in the same user message, never in the system message, followed by the pages `pagesContext`
  opened. Their bytes are reserved with the rest of the prompt.
- A failed search is logged by kind (`the web search failed (<reason>)`) and the answer runs
  without it.

### When the model asks for one

`respond.ts`, `parseSearchRequest`, `searchInstruction` in `config.ts`.

1. When a backend exists and this turn has no results yet (`offerSearch`), the system message
   (after the fixed prefix, so the cached prefix stays stable) tells the model it may answer with
   exactly `SEARCH: <query>`. The instruction is for knowledge gaps only, never a hard limit.
2. The first call is settled. The query is searched only while `budgetState` is `open`.
3. Results found: a second call (its own `reserve`) gets them, and the pages of the results,
   without the offer.
4. Nothing found, the search failed or the budget closed: the model is asked again with
   `searchFailedInstruction` (answer from what you know, say what you are unsure of), also without
   the offer.
5. A `SEARCH:` line is never posted or remembered. If the answer after step 3 or 4 is again a
   `SEARCH:` line, the reply is `replies.notFound`, which is posted and remembered like any other
   reply.

## Opening pages

An SSRF boundary: see "Opening pages" in [AI chat](../ai-chat.md) and the Safety section of the
root `AGENTS.md` before touching it.

- `pages.ts`: `isPublicIp`, `checkPageUrl` (no network: scheme,
  default port, credentials, IP literals, local names), `guardedLookup` (the `lookup` of
  `http.request`: every resolved address must be public, any shape `all: true` asks for),
  `createTransport` (`agent: false`, one socket per request), `fetchPage` (manual redirects, each
  hop rechecked, one shared deadline, content type and encoding checks, a byte cap,
  `extractReadable` for HTML, `thin` pages dropped) and `fetchPages` (links in the question all
  kept, the first `keepResults` result pages that worked). `prompt-context.ts`
  `webContext`/`pagesContext` put the text after the search results; both are on only when
  `SEARXNG_URL` is set, and a failed page logs its kind and count (`pages not opened (...)`),
  never the URL. Tests replace `runtime.pageTransport`, so no test opens a connection.
- `extract.ts`, `extract-child.ts`: a page is untrusted and the bot has one thread, so linkedom and
  Readability run in a child process (one per page, one at a time, empty env) with a deadline and a
  heap limit; past either, `stripTags` reads the page. Not a worker thread: its heap limit can abort
  the bot. Never bound Readability shape by shape; keep the bot's own work linear. The child has no
  relative runtime imports (Node runs the `.ts` in tests).

## Server lookups

- The prompt offers `lookupTools` (OpenAI function calling) when the server opted in, the question
  is a person's own (`gate` is not empty, not `noLookups`, which Shorter sets) and the provider has
  not refused them before (`runtime.lookupsOff`). What they return and what they never return is in
  [AI chat](../ai-chat.md#server-lookups).
- `askModel` returns `kind: 'tools'` while calls are still allowed. `respond.ts` `askWithLookups`
  runs them (`runLookups`, up to `maxCalls` at once), adds the round to `toolRounds` and asks again.
  After `maxRounds`, or `deadlineMs` into the question, `toolsDone` sends `tool_choice: none` and
  any further call is ignored. The rounds stay in the prompt for a web search that follows.
- A 400, 404 or 422 to a request with functions is asked once more without them, telling the model
  it cannot look anything up. Only when that works, and no round had worked before it, are lookups
  turned off until restart, so a refusal for another reason does not disable them.
- Text the model streams before its calls is already posted. When the budget is gone before the next
  call, that reply is finished with the out-of-budget line.
- `server-roster.ts` pages the member list over REST (`memberPages`): `guild.members.cache` is
  incomplete after a restart and must not be filled. A read in progress is shared, a failed one is
  not kept, and the copy is dropped after `rosterTtlMs`.
- `mayNameChannel` compares the channel with the one asked in: the asker, every role that opens
  that channel and every member an overwrite adds must be able to view it. A role or member denied
  View Channel there (Muted, Unverified) hides it unless the channel asked in shuts them out too.
  Unknown counts as no.
- A problem the model can fix (no match, several matches, bad arguments) is returned to it as
  `{ error }`; anything else is logged by error name only.
- A new lookup: a `tool(...)` entry, its zod arguments (tolerant of `null` and strings), a case in
  `lookup`, `lookupInstruction` when it covers a new kind of data, and `docs/ai-chat.md` and
  `docs/privacy.md`.

## Pictures and attached files

- `images.ts`: `messagePictures` picks a message's pictures (png/jpeg/webp/gif attachments, then
  link previews by their Discord proxy URL, then non-Lottie stickers), allowlisted hosts only
  (`imaging` `checkUrl`); up to three of the question's and the replied-to message's go to the
  model, always (there is no switch). `vision.ts` `inlinePictures` downloads each (`imaging`
  `downloadBytes`, `runtime.fileFetch ?? runtime.fetch`, after the `budgetState` check), sniffs the
  bytes, decodes with `limitInputPixels` (first frame only) and sends a JPEG of at most
  `aiChat.vision.maxSide` as a `data:` URL, so the provider never fetches from Discord. A failure
  only drops that picture. Each reserves `aiChat.vision.tokensPerImage` and none is stored.
  `respond.ts` `ask` retries once without them when the provider answers a request with pictures
  with a 4xx other than 429, so a model without image support still answers; the prompt then
  carries a count of the pictures it could not see. `unreadableNote` names the attachments the
  model was not given (the asker's own and the replied-to message's) as `PromptInput.note`.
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
