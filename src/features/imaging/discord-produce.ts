import { container } from '@sapphire/framework';
import {
  type APIInteractionGuildMember,
  AttachmentBuilder,
  type GuildMember,
  type Message,
  type User,
} from 'discord.js';
import { avatarAlt, imageAlt, quoteAlt } from './alt-text.js';
import { imageJobStart } from './cooldown.js';
import { authorAvatar, avatarUrl, replyData } from './discord-inputs.js';
import { ImagingError, messages } from './errors.js';
import { downloadImage, type Fetcher } from './fetch.js';
import { greentextText } from './greentext-input.js';
import { type ImageJobs, imageJobs } from './jobs.js';
import { type MessageSnapshot, renderScreenshot } from './message.js';
import type { DrawnResult } from './pair.js';
import { quoteText, renderQuote } from './quote.js';
import type { QuoteThemeName } from './quote-themes.js';
import { type ImageOperation, renderImage } from './render.js';
import {
  hasDirectSource,
  messageSource,
  pickSource,
  type SourceInputs,
  visibleReplyImage,
} from './source.js';
import { templateFileName } from './templates/ops.js';

/**
 * What a produce function hands back: the file (with message text to send alongside, for an op
 * that has some), or an error (`null`: nothing was given, show the usage).
 */
export type Produced = { file: AttachmentBuilder; content?: string } | { error: string | null };
export type ProduceDeps = { fetch?: Fetcher; jobs?: ImageJobs };

/** What a queued job hands back: the GIF, its size-ladder step and, when known, the input size. */
interface JobOutput {
  gif: Buffer;
  step: number;
  inputBytes?: number;
}

/**
 * Runs `task` (downloads and drawing) as one queued job, so the timeout, the concurrency limit and
 * the per-user lock cover the downloads too, and attaches the GIF as `fileName` with the alt text
 * `alt` (fixed words, see `alt-text.ts`). `ImagingError`s become their user-safe message; anything
 * unexpected is rethrown.
 */
export async function queuedJob(
  kind: string,
  fileName: string,
  alt: string,
  userId: string,
  deps: ProduceDeps,
  task: (fetcher: Fetcher, signal: AbortSignal, deadline: number) => Promise<JobOutput>,
): Promise<Produced> {
  const fetcher = deps.fetch ?? globalThis.fetch;
  const jobs = deps.jobs ?? imageJobs;
  try {
    const started = Date.now();
    const jobStarted = imageJobStart();
    const output = await jobs.run(userId, (signal, deadline) => {
      jobStarted();
      return task(fetcher, signal, deadline);
    });
    const input = output.inputBytes === undefined ? '' : `${output.inputBytes} bytes in, `;
    container.logger?.debug(
      `imaging ${kind}: ${Date.now() - started}ms, ${input}${output.gif.length} bytes out, ladder step ${output.step}`,
    );
    return { file: new AttachmentBuilder(output.gif, { name: fileName, description: alt }) };
  } catch (error) {
    if (error instanceof ImagingError) return { error: error.message };
    throw error;
  }
}

/** Builds the input image and renders it with `op`, as one queued job (see `queuedJob`). */
function renderJob(
  prepare: (fetcher: Fetcher, signal: AbortSignal) => Promise<Buffer>,
  op: ImageOperation,
  userId: string,
  deps: ProduceDeps,
  fileName = op.kind === 'gif'
    ? 'image.gif'
    : op.kind === 'effect'
      ? `${op.effect}.gif`
      : op.kind === 'template'
        ? templateFileName(op.template)
        : op.kind === 'petpet' && op.hand === 'cartoon'
          ? 'hand.gif'
          : `${op.kind}.gif`,
  alt = imageAlt(op),
): Promise<Produced> {
  return queuedJob(op.kind, fileName, alt, userId, deps, async (fetcher, signal, deadline) => {
    const buffer = await prepare(fetcher, signal);
    const rendered = await renderImage(buffer, op, { signal, deadline });
    return { gif: rendered.gif, step: rendered.step, inputBytes: buffer.length };
  });
}

/**
 * Pick the source, then download and render it as one
 * queued job. `{ error: null }` means nothing was given (show usage); other errors carry a
 * user-safe message.
 */
export async function produceImage(
  inputs: SourceInputs,
  op: ImageOperation,
  userId: string,
  deps: ProduceDeps = {},
): Promise<Produced> {
  const pick = pickSource(inputs);
  if (!pick.ok) return { error: pick.message };
  return renderJob(
    (fetch, signal) => downloadImage(pick.check, { fetch, signal }),
    op,
    userId,
    deps,
  );
}

/** Render explicit media or a visible image from the target, with an avatar as the default. */
export async function produceGreentextImage(
  user: User,
  options: {
    member: GuildMember | APIInteractionGuildMember | null;
    source: Pick<SourceInputs, 'attachment' | 'url'>;
    target?: Message | null;
    text?: string | null;
  },
  deps: ProduceDeps = {},
): Promise<Produced> {
  const { target, source } = options;
  const supplied = options.text?.trim();
  const raw = supplied || target?.content || '';
  const text = greentextText(raw);
  if (!text) return { error: messages.greentextNoText };
  if (source.attachment?.spoiler) return { error: messages.spoiler };

  const explicit = hasDirectSource(source) ? pickSource(source) : null;
  if (explicit && !explicit.ok) return { error: explicit.message };
  const targetImage = !explicit && target ? visibleReplyImage(replyData(target)) : null;

  const alt = imageAlt({ kind: 'greentext', text });
  return queuedJob(
    'greentext',
    'greentext.gif',
    alt,
    user.id,
    deps,
    async (fetch, signal, deadline) => {
      let input: Buffer | undefined;
      let story = text;
      if (targetImage) {
        try {
          input = await downloadImage(targetImage.check, { fetch, signal });
        } catch (error) {
          // A link or untyped attachment in a message might not be an image at all.
          if (
            !(error instanceof ImagingError) ||
            (error.message !== messages.notImage && error.message !== messages.video)
          ) {
            throw error;
          }
        }
        if (input && !supplied && targetImage.link) {
          story = greentextText(raw, targetImage.link);
          if (!story) throw new ImagingError(messages.greentextNoText);
        }
      }
      if (!input) {
        const pick =
          explicit ??
          pickSource({
            avatarUrl: target ? await authorAvatar(target) : avatarUrl(user, options.member),
          });
        if (!pick.ok) throw new ImagingError(pick.message ?? messages.notAllowed);
        input = await downloadImage(pick.check, { fetch, signal });
      }

      const result = await renderImage(
        input,
        { kind: 'greentext', text: story },
        { signal, deadline },
      );
      return { gif: result.gif, step: result.step, inputBytes: input.length };
    },
  );
}

/** An avatar as `avatar.gif`, animated when the avatar is. */
export async function produceAvatarImage(
  url: string,
  userId: string,
  deps: ProduceDeps = {},
): Promise<Produced> {
  const pick = pickSource({ avatarUrl: url });
  if (!pick.ok) return { error: pick.message };
  return renderJob(
    (fetch, signal) => downloadImage(pick.check, { fetch, signal }),
    { kind: 'gif' },
    userId,
    deps,
    'avatar.gif',
    avatarAlt,
  );
}

/**
 * Renders a whole message (see `messageSource`): its image alone, or a screenshot of it. The
 * avatar and image downloads and the drawing all run inside the one queued job.
 */
export async function produceMessageImage(
  snapshot: MessageSnapshot,
  op: ImageOperation,
  userId: string,
  deps: ProduceDeps = {},
): Promise<Produced> {
  const source = messageSource(snapshot.message);
  if (source.kind === 'error') return { error: source.message };
  if (source.kind === 'image') {
    return renderJob(
      (fetch, signal) => downloadImage(source.check, { fetch, signal }),
      op,
      userId,
      deps,
    );
  }
  // A bubble gets room above the screenshot and the bubble shaped for it; a caption needs neither.
  const bubble = op.kind === 'bubble';
  return renderJob(
    (fetch, signal) => renderScreenshot(snapshot, source, { fetch, signal, headroom: bubble }),
    bubble ? { ...op, shape: 'message' } : op,
    userId,
    deps,
  );
}

/**
 * Renders a message as a quote: only its text, with the author's avatar and name (attachments,
 * embeds and stickers are ignored). The text is checked first, so a textless or overlong message
 * is refused without queuing; the avatar download and the drawing run as one queued job. Take
 * the snapshot with `avatarSize: 512`.
 */
export async function produceQuoteImage(
  snapshot: MessageSnapshot,
  userId: string,
  deps: ProduceDeps = {},
  options: { theme?: QuoteThemeName } = {},
): Promise<Produced> {
  try {
    quoteText(snapshot.message.content, snapshot.names);
  } catch (error) {
    if (error instanceof ImagingError) return { error: error.message };
    throw error;
  }
  return queuedJob(
    'quote',
    'quote.gif',
    quoteAlt,
    userId,
    deps,
    async (fetch, signal, deadline) => {
      const quote = await renderQuote(snapshot, { fetch, signal, deadline, ...options });
      return { gif: quote.gif, step: quote.step };
    },
  );
}

/**
 * Downloads two avatars and draws them with `render`, as one queued job (see `queuedJob`): a
 * two-image op such as `/ship` or `/act`. Both go through the allowlist and the capped downloader
 * (once when both are the same URL). A missing, refused or broken avatar is `null` (the op draws a
 * placeholder), so one bad avatar never fails the whole image.
 */
export async function producePairImage(
  urls: readonly [string, string],
  render: (
    avatars: [Buffer | null, Buffer | null],
    signal: AbortSignal,
    deadline: number,
  ) => Promise<Pick<DrawnResult, 'gif' | 'step'>>,
  options: { kind: string; fileName: string; alt: string; userId: string },
  deps: ProduceDeps = {},
): Promise<Produced> {
  return queuedJob(
    options.kind,
    options.fileName,
    options.alt,
    options.userId,
    deps,
    async (fetch, signal, deadline) => {
      const download = async (url: string): Promise<Buffer | null> => {
        const pick = pickSource({ avatarUrl: url });
        if (!pick.ok) return null;
        return downloadImage(pick.check, { fetch, signal }).catch((error: unknown) => {
          if (signal.aborted) throw error;
          return null;
        });
      };
      const [first, second] = urls;
      const a = download(first);
      const b = second === first ? a : download(second);
      // Both at once: awaiting one by one would leave the second rejection unhandled on abort.
      const avatars: [Buffer | null, Buffer | null] = await Promise.all([a, b]);
      signal.throwIfAborted();
      const result = await render(avatars, signal, deadline);
      return { gif: result.gif, step: result.step };
    },
  );
}
