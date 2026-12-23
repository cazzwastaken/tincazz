/**
 * Readable text of an HTML page. A page is untrusted input and the bot runs on one thread, so the
 * main thread only does linear work here: the DOM and Readability run in a worker thread
 * (`extract-worker.ts`) with a deadline and a memory limit, and a page that exceeds either is read
 * by `stripTags` instead.
 */
import { Worker } from 'node:worker_threads';
import { aiChat } from './config.js';
import type { Extracted } from './extract-worker.js';

export interface Readable {
  title: string;
  text: string;
}

export interface ExtractLimits {
  /** Parsing and Readability, counted from when the worker is ready. */
  parseMs: number;
  /** Starting the worker and loading its modules. */
  bootMs: number;
  /** Heap of the worker. */
  memoryMb: number;
}

export const tidy = (text: string) =>
  text
    .replace(/\r/g, '')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

const oneLine = (text: string) => tidy(text).replace(/\s+/g, ' ');

/** The title of markup: the first `<title>` element holding only text. */
function findTitle(html: string): string {
  const opening = /<title/gi;
  while (opening.exec(html)) {
    const open = html.indexOf('>', opening.lastIndex);
    if (open < 0) break;
    const close = html.indexOf('<', open + 1);
    if (close < 0) break;
    if (html.slice(close, close + 8).toLowerCase() === '</title>')
      return html.slice(open + 1, close);
    // Every `<title` before `open` ends at the same `>`, so none of them can match either.
    opening.lastIndex = open + 1;
  }
  return '';
}

/** Every `<!-- -->` comment as a space; an unclosed one stays. */
function dropComments(html: string): string {
  let out = '';
  let from = 0;
  for (;;) {
    const open = html.indexOf('<!--', from);
    const close = open < 0 ? -1 : html.indexOf('-->', open + 4);
    if (close < 0) return out + html.slice(from);
    out += `${html.slice(from, open)} `;
    from = close + 3;
  }
}

/** Every element whose content is not text, as a space; an unclosed one stays. */
function dropRawElements(html: string): string {
  const opening = /<(script|style|noscript|svg|template)\b/gi;
  /** Names with no closing tag left, so the rest of the page is not searched for one again. */
  const unclosed = new Set<string>();
  let out = '';
  let from = 0;
  for (let match = opening.exec(html); match; match = opening.exec(html)) {
    const name = (match[1] ?? '').toLowerCase();
    if (unclosed.has(name)) continue;
    const closing = new RegExp(`</${name}\\s*>`, 'gi');
    closing.lastIndex = opening.lastIndex;
    if (!closing.exec(html)) {
      unclosed.add(name);
      continue;
    }
    out += `${html.slice(from, match.index)} `;
    from = opening.lastIndex = closing.lastIndex;
  }
  return out + html.slice(from);
}

/** Text of markup without building a tree, in linear time: what a page gets without the worker. */
export function stripTags(html: string): Readable {
  const decode = (text: string) =>
    text
      .replace(/&nbsp;/g, ' ')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#0?39;|&apos;/g, "'")
      .replace(/&amp;/g, '&');
  const body = dropRawElements(dropComments(html));
  // No tag can end past the last `>`. Leaving that tail out keeps the two patterns linear: inside
  // the rest, every `<` has a `>` to stop at.
  const end = body.lastIndexOf('>') + 1;
  const text =
    body
      .slice(0, end)
      .replace(
        /<\/?(?:p|div|br|li|tr|h[1-6]|section|article|ul|ol|table|blockquote|pre)\b[^>]*>/gi,
        '\n',
      )
      .replace(/<[^>]*>/g, ' ') + body.slice(end);
  return { title: oneLine(decode(findTitle(html))), text: tidy(decode(text)) };
}

function readable(page: Extracted): Readable {
  let title = oneLine(page.title);
  let text = '';
  if (page.article) {
    text = tidy(page.article);
    title = oneLine(page.articleTitle) || title;
  }
  if (text.length < aiChat.page.minChars) text = tidy(page.body);
  return { title, text };
}

// Node runs the sources in tests and under `pnpm dev`, the compiled files in production.
const workerUrl = new URL(
  import.meta.url.endsWith('.ts') ? './extract-worker.ts' : './extract-worker.js',
  import.meta.url,
);

/** Runs one worker to its end. Never rejects; undefined when it gives no result. */
function runWorker(
  html: string,
  { parseMs, bootMs, memoryMb }: ExtractLimits,
  signal: AbortSignal | undefined,
): Promise<Extracted | undefined> {
  return new Promise((resolve) => {
    let worker: Worker;
    try {
      worker = new Worker(workerUrl, {
        workerData: html,
        resourceLimits: { maxOldGenerationSizeMb: memoryMb },
      });
    } catch {
      resolve(undefined);
      return;
    }
    let result: Extracted | undefined;
    const stop = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      const done = () => resolve(result);
      worker.terminate().then(done, done);
    };
    let timer = setTimeout(stop, bootMs);
    worker.on('message', (message: 'ready' | Extracted) => {
      if (message === 'ready') {
        clearTimeout(timer);
        timer = setTimeout(stop, parseMs);
        return;
      }
      result = message;
      stop();
    });
    // Out of memory, or markup the parser throws on.
    worker.on('error', stop);
    worker.on('exit', stop);
    signal?.addEventListener('abort', stop, { once: true });
    // After the listeners, which would ref it again: a page being read never delays a shutdown.
    worker.unref();
  });
}

/** Ends with the last worker started or waiting: there is at most one at a time. */
let queue: Promise<unknown> = Promise.resolve();

/**
 * Runs `job` after those before it. A call aborted while it waits returns at once; one aborted
 * while its worker runs returns when that worker is gone.
 */
function inTurn<T>(job: () => Promise<T>, signal: AbortSignal | undefined): Promise<T | undefined> {
  return new Promise((resolve) => {
    let started = false;
    const leave = () => {
      if (!started) resolve(undefined);
    };
    signal?.addEventListener('abort', leave, { once: true });
    queue = queue.then(async () => {
      signal?.removeEventListener('abort', leave);
      started = true;
      resolve(signal?.aborted ? undefined : await job());
    });
  });
}

/** Readable text and title of an HTML document. Never rejects. */
export async function extractReadable(
  html: string,
  { signal, limits = aiChat.page.extract }: { signal?: AbortSignal; limits?: ExtractLimits } = {},
): Promise<Readable> {
  // A fragment without a root (or a body cut at the byte cap) still needs a document around it.
  const source = /<(?:html|body)[\s>]/i.test(html) ? html : `<html><body>${html}</body></html>`;
  const page = await inTurn(() => runWorker(source, limits, signal), signal);
  return page ? readable(page) : stripTags(source);
}
