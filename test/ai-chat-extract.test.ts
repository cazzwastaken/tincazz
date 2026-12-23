import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import * as fc from 'fast-check';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { aiChat, extractReadable, stripTags } from '../src/features/ai-chat/index.js';

/** The extraction processes started, how many are alive, and the most alive at once. */
const children = vi.hoisted(() => ({
  pids: [] as number[],
  environments: [] as string[],
  alive: 0,
  most: 0,
}));

vi.mock('node:child_process', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:child_process')>();
  const { readFileSync } = await import('node:fs');
  const fork = (...args: Parameters<typeof real.fork>) => {
    const child = real.fork(...args);
    if (child.pid !== undefined) {
      children.pids.push(child.pid);
      if (process.platform === 'linux')
        children.environments.push(readFileSync(`/proc/${child.pid}/environ`, 'utf8'));
      children.most = Math.max(children.most, ++children.alive);
      child.once('exit', () => children.alive--);
    }
    return child;
  };
  return { ...real, fork };
});

beforeEach(() => {
  Object.assign(children, { pids: [], environments: [], alive: 0, most: 0 });
});

/** Every process started is gone, not only told to go. */
function expectNoneLeft(): void {
  expect(children.alive).toBe(0);
  for (const pid of children.pids) expect(() => process.kill(pid, 0)).toThrow('ESRCH');
}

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
    expectNoneLeft();
  });

  it.runIf(process.platform === 'linux')('gives the child none of the environment', async () => {
    vi.stubEnv('DISCORD_TOKEN', 'sentinel-secret');
    try {
      await extractReadable(page(`<p>${sentence}</p>`), { limits: unhurried });
    } finally {
      vi.unstubAllEnvs();
    }
    expect(children.environments).toHaveLength(1);
    const names = (children.environments[0] ?? '').split('\0').filter(Boolean);
    // Only what Node itself needs for the channel.
    expect(names.filter((entry) => !entry.startsWith('NODE_CHANNEL_'))).toEqual([]);
  });

  it('reads a long flat thread through Readability', async () => {
    const posts = Array.from({ length: 6_000 }, (_, i) => `<p>Post ${i}: ${sentence}</p>`);
    const source = page(`<nav>menu entry</nav><div>${posts.join('\n')}</div>`);
    const { text } = await extractReadable(source, { limits: unhurried });
    expect(text).toContain('Post 1000:');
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

  it('reads a page whose parsed body comes out empty', async () => {
    const words = 'The parser reads the text of this page. '.repeat(20).trim();
    // No `<html>` around the body: linkedom's `document.body` is then empty.
    const { text } = await extractReadable(`<body><p>${words}</p></body>`);
    expect(text).toBe(words);
    // A page that needs JavaScript still has next to nothing to read.
    const app = `<html><body><div id="root"></div><script>${words}</script></body></html>`;
    expect((await extractReadable(app)).text).toBe('');
  });

  it('never rejects, whatever the markup', async () => {
    const piece = fc.constantFrom(
      ...['<', '>', '/', '"', '=', ' ', 'x', '&amp;', '<!--', '-->', '<!', '<?', '<html>'],
      ...['<body>', '<title>', '</title>', '<script', '<svg>', '<div', '</p>', '<table>'],
    );
    await fc.assert(
      fc.property(fc.array(piece, { maxLength: 40 }), async (pieces) => {
        const read = await extractReadable(pieces.join(''));
        expect(typeof read.title).toBe('string');
        expect(typeof read.text).toBe('string');
      }),
      { numRuns: 15 },
    );
    expectNoneLeft();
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
      expectNoneLeft();
    },
    30_000,
  );

  const long = page(`<nav>menu entry</nav><article>${`<p>${sentence}</p>`.repeat(30)}</article>`);
  it('survives a page that runs the child out of memory, with the production limits', async () => {
    // From a separate process: a failure here is the process aborting, not an exception.
    const extract = new URL('../src/features/ai-chat/extract.ts', import.meta.url).href;
    const script = `
      const { extractReadable } = await import(${JSON.stringify(extract)});
      const { text } = await extractReadable('<body>' + '<'.repeat(599_000));
      console.log(text.length, /^<+$/.test(text));
    `;
    const { stdout } = await promisify(execFile)(process.execPath, [
      '--import',
      new URL('./support/resolve-ts.ts', import.meta.url).href,
      '--input-type=module',
      '--eval',
      script,
    ]);
    expect(stdout.trim()).toBe('599000 true');
  }, 30_000);

  it('falls back when the child runs out of memory or time, or does not start', async () => {
    const big = page(fill('<p>x</p>', 300_000));
    expect(await extractReadable(big, { limits: { ...limits, memoryMb: 16 } })).toEqual(
      stripTags(big),
    );
    expect(await extractReadable(long, { limits: { ...limits, bootMs: 1 } })).toEqual(
      stripTags(long),
    );
    expect(await extractReadable(long, { limits: { ...limits, memoryMb: 1 } })).toEqual(
      stripTags(long),
    );
    expect(children.pids).toHaveLength(3);
    expectNoneLeft();
    // And the next page is read as usual.
    expect((await extractReadable(long, { limits: unhurried })).text).not.toContain('menu entry');
  }, 30_000);

  it('runs one child at a time', async () => {
    const read = await Promise.all(
      [1, 2, 3].map(() => extractReadable(long, { limits: unhurried })),
    );
    expect(new Set(read.map((r) => r.text)).size).toBe(1);
    expect(read[0]?.text).not.toContain('menu entry');
    expect(children.pids).toHaveLength(3);
    expect(children.most).toBe(1);
    expectNoneLeft();
  });

  it('stops at once when the page is aborted, running or waiting', async () => {
    const hostile = `<body>${fill('<div>')}`;
    const running = new AbortController();
    const waiting = new AbortController();
    const unlimited = { ...limits, parseMs: 60_000 };
    const first = extractReadable(hostile, { signal: running.signal, limits: unlimited });
    const second = extractReadable(long, { signal: waiting.signal });
    waiting.abort();
    // The waiting call does not wait for the child ahead of it.
    expect(await second).toEqual(stripTags(long));
    setTimeout(() => running.abort(), 100);
    expect(await first).toEqual(stripTags(hostile));
    await extractReadable(long, { signal: AbortSignal.abort() });
    expect(children.pids).toHaveLength(1);
    expectNoneLeft();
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

  it('never throws', async () => {
    await fc.assert(fc.property(fc.string({ unit: 'binary' }), (source) => void stripTags(source)));
  });
});
