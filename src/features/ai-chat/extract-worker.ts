/**
 * The worker thread of `extract.ts`: builds the DOM and runs Readability on one page. Both can take
 * super-linear time, which is why they run here, where the parent can stop them.
 *
 * Node runs this file directly in tests (type stripping), so it has no relative runtime imports.
 */
import { parentPort, workerData } from 'node:worker_threads';
import { Readability } from '@mozilla/readability';
import { parseHTML } from 'linkedom';

/** The raw strings of a parsed page; the parent tidies them and picks. */
export interface Extracted {
  /** The document's own title. */
  title: string;
  /** Readability's title and text, empty when it finds no article. */
  articleTitle: string;
  article: string;
  /** All text left in the body, for a page whose article is too short. */
  body: string;
}

function extract(html: string): Extracted {
  const { document } = parseHTML(html);
  for (const element of document.querySelectorAll(
    'script, style, noscript, svg, template, iframe, form',
  ))
    element.remove();
  const title = document.title ?? '';
  let articleTitle = '';
  let article = '';
  try {
    const parsed = new Readability(document as never, { charThreshold: 100 }).parse();
    articleTitle = parsed?.title ?? '';
    article = parsed?.textContent ?? '';
  } catch {
    // The body text below still stands.
  }
  return { title, articleTitle, article, body: document.body?.textContent ?? '' };
}

// Imports are done: the parent's parsing deadline starts here, so a slow boot does not eat it.
parentPort?.postMessage('ready');
// A page the parser cannot take throws, and the parent falls back.
parentPort?.postMessage(extract(workerData as string));
