/**
 * The child process of `extract.ts`: builds the DOM and runs Readability on one page. Both can take
 * super-linear time and memory, which is why they run here, where the parent can kill them: running
 * out of memory aborts the process it happens in, so a thread would not do.
 *
 * Node runs this file directly in tests (type stripping), so it has no relative runtime imports.
 */
import { Readability } from '@mozilla/readability';
import { parseHTML } from 'linkedom';

export interface ExtractRequest {
  html: string;
  /** Most characters sent back of each title and of each text. */
  maxTitleChars: number;
  maxTextChars: number;
}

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

function extract({ html, maxTitleChars, maxTextChars }: ExtractRequest): Extracted {
  const { document } = parseHTML(html);
  for (const element of document.querySelectorAll(
    'script, style, noscript, svg, template, iframe, form',
  ))
    element.remove();
  const title = (document.title ?? '').slice(0, maxTitleChars);
  let articleTitle = '';
  let article = '';
  try {
    const parsed = new Readability(document as never, { charThreshold: 100 }).parse();
    articleTitle = parsed?.title?.slice(0, maxTitleChars) ?? '';
    article = parsed?.textContent?.slice(0, maxTextChars) ?? '';
  } catch {
    // The body text below still stands.
  }
  const body = (document.body?.textContent ?? '').slice(0, maxTextChars);
  return { title, articleTitle, article, body };
}

// The parent is gone or has given up: there is nothing left to do. This runs between tasks, so a
// parse in progress finishes first.
process.on('disconnect', () => process.exit());
// A page the parser cannot take throws, which ends this process, and the parent falls back.
process.once('message', (request) => process.send?.(extract(request as ExtractRequest)));
// Imports are done: the parent's parsing deadline starts here, so a slow boot does not eat it.
process.send?.('ready');
