import fc from 'fast-check';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { aiChat, extractReadable, stripTags } from '../src/features/ai-chat/index.js';

/** How many extraction workers were started, are alive, and were alive at once. */
const workers = vi.hoisted(() => ({ started: 0, alive: 0, most: 0 }));

vi.mock('node:worker_threads', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:worker_threads')>();
  class Worker extends real.Worker {
    constructor(...args: ConstructorParameters<typeof real.Worker>) {
      super(...args);
      workers.started++;
      workers.most = Math.max(workers.most, ++workers.alive);
      this.once('exit', () => workers.alive--);
    }
  }
  return { ...real, Worker };
});

beforeEach(() => {
  Object.assign(workers, { started: 0, alive: 0, most: 0 });
});

const sentence = 'Some readable text, with commas, about pointers &amp; offsets. ';
const plain = sentence.replace('&amp;', '&');
const size: number = aiChat.page.maxBytes;
const limits = aiChat.page.extract;
/** For pages that must be read through Readability, however loaded the machine is. */
const unhurried = { ...limits, parseMs: 15_000, bootMs: 15_000 };
const fill = (unit: string, length = size) => unit.repeat(Math.floor(length / unit.length));
const page = (body: string, title = 'A guide to pointers') =>
  `<html><head><title>${title}</title></head><body>${body}</body></html>`;

describe('extractReadable', () => {
  it('reads an ordinary page through Readability', async () => {
    const source = page(
      `<nav><a href="/">home</a></nav><article><h1>A guide to pointers</h1>${`<p>${sentence}<!-- note --></p>`.repeat(6)}</article><script>evil()</script><footer>imprint</footer>`,
    );
    expect(await extractReadable(source, { limits: unhurried })).toEqual({
      title: 'A guide to pointers',
      text: plain.repeat(6).trim(),
    });
    expect(workers.alive).toBe(0);
  });

  it('reads a long flat thread through Readability', async () => {
    const posts = Array.from({ length: 6_000 }, (_, i) => `<p>Post ${i}: ${sentence}</p>`);
    const source = page(`<nav>menu entry</nav><div>${posts.join('\n')}</div>`);
    const { text } = await extractReadable(source, { limits: unhurried });
    expect(text).toContain('Post 5999:');
    // Only Readability leaves the navigation out.
    expect(text).not.toContain('menu entry');
  });

  it('takes a fragment, broken markup and nothing at all', async () => {
    expect((await extractReadable(`<div>${sentence.repeat(5)}</div>`)).text).toBe(
      plain.repeat(5).trim(),
    );
    expect(await extractReadable('')).toEqual({ title: '', text: '' });
    expect(await extractReadable('<<<>>>')).toEqual({ title: '', text: '<<<>>>' });
  });

  it('never rejects, whatever the markup', async () => {
    const piece = fc.constantFrom(
      ...['<', '>', '/', '"', '=', ' ', 'x', '&amp;', '<!--', '-->', '<!', '<?', '<html>'],
      ...['<body>', '<title>', '</title>', '<script', '<svg>', '<div', '</p>', '<table>'],
    );
    await fc.assert(
      fc.asyncProperty(fc.array(piece, { maxLength: 40 }), async (pieces) => {
        const read = await extractReadable(pieces.join(''));
        expect(typeof read.title).toBe('string');
        expect(typeof read.text).toBe('string');
      }),
      { numRuns: 15 },
    );
    expect(workers.alive).toBe(0);
  }, 30_000);

  const hugeClass = Array.from({ length: 80_000 }, (_, i) => i.toString(36))
    .join(' ')
    .slice(0, 480_000);

  it.each<[string, string]>([
    [
      'a huge class list beside thousands of siblings',
      `<body><div><div class="c ${hugeClass}">${`<p>${sentence}</p>`.repeat(60)}</div>${'<p class="c">x.</p>'.repeat(5_000)}</div></body>`,
    ],
    [
      'text pieces under nested tables and headings',
      `<body>${'<table><tr><td>'.repeat(30)}${fill('<h2>a&amp;b&amp;c&amp;d&amp;e</h2>', size - 1_000)}</body>`,
    ],
    ['very deep nesting', `<body>${fill('<div>')}${sentence.repeat(5)}`],
    ['nothing but opening brackets', `<body>${fill('<')}`],
  ])(
    'gives up on %s and returns the plain text, without blocking',
    async (_name, source) => {
      let last = Date.now();
      let longest = 0;
      let ticks = 0;
      const timer = setInterval(() => {
        longest = Math.max(longest, Date.now() - last);
        last = Date.now();
        ticks++;
      }, 20);
      try {
        // A short deadline, so a fast machine does not finish what this one cannot.
        const read = await extractReadable(source, { limits: { ...unhurried, parseMs: 300 } });
        expect(read).toEqual(stripTags(source));
      } finally {
        clearInterval(timer);
      }
      expect(ticks).toBeGreaterThan(5);
      expect(longest).toBeLessThan(1_000);
      expect(workers.alive).toBe(0);
    },
    30_000,
  );

  const long = page(`<nav>menu entry</nav><article>${`<p>${sentence}</p>`.repeat(30)}</article>`);
  it('falls back when the worker runs out of memory or time', async () => {
    const big = page(fill('<p>x</p>', 300_000));
    expect(await extractReadable(big, { limits: { ...limits, memoryMb: 16 } })).toEqual(
      stripTags(big),
    );
    expect(await extractReadable(long, { limits: { ...limits, bootMs: 1 } })).toEqual(
      stripTags(long),
    );
    expect(workers).toMatchObject({ started: 2, alive: 0 });
    // And the next page is read as usual.
    expect((await extractReadable(long, { limits: unhurried })).text).not.toContain('menu entry');
  }, 30_000);

  it('runs one worker at a time', async () => {
    const read = await Promise.all(
      [1, 2, 3].map(() => extractReadable(long, { limits: unhurried })),
    );
    expect(new Set(read.map((r) => r.text)).size).toBe(1);
    expect(read[0]?.text).not.toContain('menu entry');
    expect(workers).toEqual({ started: 3, alive: 0, most: 1 });
  });

  it('stops at once when the page is aborted, running or waiting', async () => {
    const hostile = `<body>${fill('<div>')}`;
    const running = new AbortController();
    const waiting = new AbortController();
    const unlimited = { ...limits, parseMs: 60_000 };
    const first = extractReadable(hostile, { signal: running.signal, limits: unlimited });
    const second = extractReadable(long, { signal: waiting.signal });
    waiting.abort();
    // The waiting call does not wait for the worker ahead of it.
    expect(await second).toEqual(stripTags(long));
    setTimeout(() => running.abort(), 100);
    expect(await first).toEqual(stripTags(hostile));
    await extractReadable(long, { signal: AbortSignal.abort() });
    expect(workers).toMatchObject({ started: 1, alive: 0 });
  }, 30_000);
});

describe('stripTags', () => {
  it('keeps the words, the title and the line breaks', () => {
    const source = page(
      '<!-- hidden --><script>var a = "<p>";</script ><p class="a">one &lt;two&gt;</p><ul><li>three</li></ul><STYLE>.x{}</STYLE>four<br/>five',
      'Deep &amp; wide',
    );
    expect(stripTags(source)).toEqual({
      title: 'Deep & wide',
      text: 'Deep & wide\none <two>\n\nthree\n\nfour\nfive',
    });
    expect(stripTags('a<!-- b <i>c</i> d').text).toBe('a c d');
    expect(stripTags('a<script>b').text).toBe('a b');
  });

  it('is linear on unterminated markup', () => {
    const units = ['<a ', '<!--', '<script', '<title', '<title>', '<', '<p ', '</script ', '&amp'];
    for (const unit of units) {
      for (const source of [fill(unit), `<body>${fill(unit)}</body>`]) {
        const started = Date.now();
        stripTags(source);
        expect(Date.now() - started, unit).toBeLessThan(2_000);
      }
    }
  }, 30_000);

  it('never throws', () => {
    fc.assert(fc.property(fc.string({ unit: 'binary' }), (source) => void stripTags(source)));
  });
});
