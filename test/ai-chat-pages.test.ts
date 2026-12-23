import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Readability } from '@mozilla/readability';
import fc from 'fast-check';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  aiChat,
  checkPageUrl,
  createTransport,
  extractReadable,
  fetchPage,
  fetchPages,
  formatPages,
  guardedLookup,
  isPublicIp,
  type PageResponse,
  type Transport,
  tooComplex,
} from '../src/features/ai-chat/index.js';

const article = (words: number) =>
  `<html><head><title>Guide</title></head><body><nav>menu menu</nav><article><h1>Guide</h1>${'<p>Real content about pointers and memory scanning. </p>'.repeat(words)}</article><script>evil()</script></body></html>`;

function response(
  status: number,
  headers: Record<string, string>,
  body: string | Uint8Array[] = '',
): PageResponse {
  const chunks = typeof body === 'string' ? [new TextEncoder().encode(body)] : body;
  return {
    status,
    headers,
    body: (async function* () {
      yield* chunks;
    })(),
    destroy: vi.fn(),
  };
}

const html = (body: string) => response(200, { 'content-type': 'text/html; charset=utf-8' }, body);

describe('isPublicIp', () => {
  it('accepts ordinary public addresses', () => {
    for (const ip of [
      '8.8.8.8',
      '1.1.1.1',
      '93.184.216.34',
      '2606:4700:4700::1111',
      '2a00:1450:4001::200e',
    ])
      expect(isPublicIp(ip), ip).toBe(true);
  });

  it('refuses every private, loopback, link-local and special address', () => {
    for (const ip of [
      '0.0.0.0',
      '10.1.2.3',
      '100.64.0.1',
      '127.0.0.1',
      '127.255.255.254',
      '169.254.169.254',
      '172.16.0.1',
      '172.31.255.255',
      '192.0.0.1',
      '192.168.1.1',
      '198.18.0.1',
      '224.0.0.1',
      '240.0.0.1',
      '255.255.255.255',
      '::',
      '::1',
      'fc00::1',
      'fd12:3456::1',
      'fe80::1',
      'fe80::1%eth0',
      'ff02::1',
      '2001:db8::1',
      '2002:7f00:1::1',
      '2001::1',
      '64:ff9b::7f00:1',
      '::ffff:127.0.0.1',
      '::ffff:7f00:1',
      '::ffff:10.0.0.1',
      '::127.0.0.1',
      '[::1]',
      'not an ip',
      '',
    ])
      expect(isPublicIp(ip), ip).toBe(false);
  });

  it('judges an IPv4-mapped address by the IPv4 address inside it', () => {
    expect(isPublicIp('::ffff:8.8.8.8')).toBe(true);
    expect(isPublicIp('::ffff:192.168.0.1')).toBe(false);
  });

  it('refuses every address of the private ranges (property)', () => {
    const octet = fc.integer({ min: 0, max: 255 });
    fc.assert(
      fc.property(octet, octet, octet, (a, b, c) => {
        expect(isPublicIp(`10.${a}.${b}.${c}`)).toBe(false);
        expect(isPublicIp(`127.${a}.${b}.${c}`)).toBe(false);
        expect(isPublicIp(`192.168.${b}.${c}`)).toBe(false);
        expect(isPublicIp(`172.${16 + (a % 16)}.${b}.${c}`)).toBe(false);
        expect(isPublicIp(`169.254.${b}.${c}`)).toBe(false);
        expect(isPublicIp(`::ffff:10.${a}.${b}.${c}`)).toBe(false);
      }),
    );
  });

  it('never throws (property)', () => {
    fc.assert(
      fc.property(fc.string({ unit: 'binary', maxLength: 60 }), (text) => {
        expect(typeof isPublicIp(text)).toBe('boolean');
      }),
    );
  });
});

describe('checkPageUrl', () => {
  it('accepts a plain public http(s) URL', () => {
    for (const url of [
      'https://example.com/a?b=1#c',
      'http://docs.example.org/x',
      'https://8.8.8.8/',
    ])
      expect(checkPageUrl(url).ok, url).toBe(true);
  });

  it('refuses private literals in every spelling, local names, other schemes, ports and credentials', () => {
    const refused: Array<[string, string]> = [
      ['http://127.0.0.1/', 'address'],
      ['http://127.1/', 'address'],
      ['http://2130706433/', 'address'],
      ['http://0x7f.0.0.1/', 'address'],
      ['http://017700000001/', 'address'],
      ['http://[::1]/', 'address'],
      ['http://[::ffff:127.0.0.1]/', 'address'],
      ['http://[fd00::1]/', 'address'],
      ['http://169.254.169.254/latest/meta-data', 'address'],
      ['http://10.0.0.5/', 'address'],
      ['http://localhost/', 'address'],
      ['http://LOCALHOST./', 'address'],
      ['http://app.localhost/', 'address'],
      ['http://searxng/', 'address'],
      ['http://searxng:8080/', 'port'],
      ['http://printer.local/', 'address'],
      ['https://example.com:8443/', 'port'],
      ['https://user:pw@example.com/', 'credentials'],
      ['file:///etc/passwd', 'scheme'],
      ['ftp://example.com/', 'scheme'],
      ['javascript:alert(1)', 'scheme'],
      ['not a url', 'invalid'],
    ];
    for (const [url, reason] of refused) {
      const check = checkPageUrl(url);
      expect(check.ok, url).toBe(false);
      expect(check.ok ? '' : check.reason, url).toBe(reason);
    }
  });

  it('never throws (property)', () => {
    fc.assert(
      fc.property(fc.string({ unit: 'binary', maxLength: 100 }), (text) => {
        expect(typeof checkPageUrl(text).ok).toBe('boolean');
      }),
    );
  });
});

describe('guardedLookup', () => {
  const lookup = (addresses: string[] | Error) =>
    guardedLookup(async () => {
      if (addresses instanceof Error) throw addresses;
      return addresses;
    });
  const run = (fn: ReturnType<typeof guardedLookup>, options: { all?: boolean; family?: number }) =>
    new Promise<{ error?: { code?: string }; args: unknown[] }>((resolve) => {
      fn('evil.example', options, (...args: unknown[]) => {
        const [error, ...rest] = args;
        resolve({ error: error as { code?: string } | undefined, args: rest });
      });
    });

  it('refuses a name that resolves to a private address, even when others are public', async () => {
    for (const addresses of [['10.0.0.1'], ['93.184.216.34', '127.0.0.1'], ['::1'], []]) {
      const result = await run(lookup(addresses), { all: true });
      expect(result.error, addresses.join()).toBeTruthy();
    }
    expect((await run(lookup(['192.168.0.9']), { all: true })).error?.code).toBe(
      'ERR_BLOCKED_ADDRESS',
    );
  });

  it('answers in the shape Node asks for', async () => {
    const all = await run(lookup(['93.184.216.34', '2606:2800::1']), { all: true });
    expect(all.error).toBeNull();
    expect(all.args[0]).toEqual([
      { address: '93.184.216.34', family: 4 },
      { address: '2606:2800::1', family: 6 },
    ]);
    const single = await run(lookup(['93.184.216.34']), {});
    expect(single.args).toEqual(['93.184.216.34', 4]);
    const v6 = await run(lookup(['93.184.216.34', '2606:2800::1']), { family: 6 });
    expect(v6.args).toEqual(['2606:2800::1', 6]);
  });

  it('passes a resolver failure on', async () => {
    const result = await run(lookup(new Error('nxdomain')), { all: true });
    expect(result.error?.code).toBeUndefined();
    expect(result.error).toBeTruthy();
  });
});

describe('fetchPage', () => {
  const page = (transport: Transport, url = 'https://example.com/a') =>
    fetchPage({ url, transport });

  it('returns the readable text and title, without menus and scripts', async () => {
    const result = await page(async () => html(article(20)));
    expect(result.kind).toBe('ok');
    if (result.kind !== 'ok') return;
    expect(result.title).toBe('Guide');
    expect(result.text).toContain('Real content about pointers');
    expect(result.text).not.toContain('evil()');
    expect(result.text).not.toContain('menu menu');
    expect(Array.from(result.text).length).toBeLessThanOrEqual(aiChat.page.maxChars);
  });

  it('follows a redirect and rechecks the new URL', async () => {
    const seen: string[] = [];
    const transport: Transport = async (url) => {
      seen.push(url.href);
      return url.pathname === '/a' ? response(302, { location: '/b' }) : html(article(20));
    };
    expect((await page(transport)).kind).toBe('ok');
    expect(seen).toEqual(['https://example.com/a', 'https://example.com/b']);
  });

  it('refuses a redirect to a private address without connecting to it', async () => {
    for (const location of [
      'http://127.0.0.1/admin',
      'http://169.254.169.254/latest/meta-data/',
      'http://[::1]:80/',
      'http://localhost/',
      'http://searxng:8080/',
      'file:///etc/passwd',
      'https://user:pw@example.com/',
    ]) {
      const calls: string[] = [];
      const transport: Transport = async (url) => {
        calls.push(url.href);
        return response(302, { location });
      };
      const result = await page(transport);
      expect(result.kind, location).toBe('error');
      expect(calls, location).toEqual(['https://example.com/a']);
    }
  });

  it('gives up after too many redirects', async () => {
    const transport: Transport = async () => response(302, { location: '/again' });
    expect(await page(transport)).toEqual({ kind: 'error', reason: 'redirects' });
  });

  it('refuses a private URL before any connection', async () => {
    const transport = vi.fn(async () => html(article(20)));
    expect(await page(transport, 'http://127.0.0.1/')).toEqual({
      kind: 'error',
      reason: 'address',
    });
    expect(transport).not.toHaveBeenCalled();
  });

  it('reads only the allowed content types, uncompressed, with status 200', async () => {
    const cases: Array<[PageResponse, string]> = [
      [response(200, { 'content-type': 'image/png' }, 'x'), 'type'],
      [response(200, { 'content-type': 'application/pdf' }, 'x'), 'type'],
      [response(200, {}, 'x'), 'type'],
      [response(200, { 'content-type': 'text/html', 'content-encoding': 'gzip' }, 'x'), 'encoding'],
      [response(404, { 'content-type': 'text/html' }, article(20)), 'http 404'],
      [response(302, {}), 'redirect'],
    ];
    for (const [res, reason] of cases) {
      expect(await page(async () => res), reason).toEqual({ kind: 'error', reason });
    }
  });

  it('reads plain text and JSON as they are', async () => {
    const text = 'line of text. '.repeat(40);
    for (const type of ['text/plain', 'application/json', 'text/markdown']) {
      const result = await page(async () => response(200, { 'content-type': type }, text));
      expect(result.kind, type).toBe('ok');
    }
  });

  it('stops reading at the byte cap and still uses what it has', async () => {
    const chunk = new TextEncoder().encode(
      '<p>Pointer scanning notes and more notes. </p>'.repeat(2000),
    );
    let read = 0;
    const body = (async function* () {
      for (let i = 0; i < 1000; i++) {
        read++;
        yield chunk;
      }
    })();
    const destroy = vi.fn();
    const result = await page(async () => ({
      status: 200,
      headers: { 'content-type': 'text/html' },
      body,
      destroy,
    }));
    expect(result, JSON.stringify(result)).toMatchObject({ kind: 'ok' });
    expect(read * chunk.byteLength).toBeLessThan(aiChat.page.maxBytes + 2 * chunk.byteLength);
    expect(destroy).toHaveBeenCalled();
  });

  it('drops a page with almost no text (usually one that needs JavaScript)', async () => {
    const result = await page(async () =>
      html('<html><body><div id="root"></div><script>render()</script></body></html>'),
    );
    expect(result).toEqual({ kind: 'error', reason: 'thin' });
  });

  it('reports blocked, timeout and network failures by kind, with no URL or message', async () => {
    const blocked = await page(async () => {
      throw Object.assign(new Error('blocked address for 10.0.0.1'), {
        code: 'ERR_BLOCKED_ADDRESS',
      });
    });
    expect(blocked).toEqual({ kind: 'error', reason: 'blocked' });
    expect(
      await page(async () => {
        throw Object.assign(new Error('slow'), { name: 'TimeoutError' });
      }),
    ).toEqual({ kind: 'error', reason: 'timeout' });
    expect(
      await page(async () => {
        throw new TypeError('connect ECONNREFUSED');
      }),
    ).toEqual({ kind: 'error', reason: 'network' });
  });

  it('is cut to the deadline it shares across hops', async () => {
    const controller = new AbortController();
    const transport: Transport = async (_url, signal) => {
      controller.abort();
      expect(signal).toBe(controller.signal);
      throw new Error('aborted');
    };
    expect(
      await fetchPage({ url: 'https://example.com/', transport, signal: controller.signal }),
    ).toEqual({
      kind: 'error',
      reason: 'timeout',
    });
  });
});

describe('extractReadable', () => {
  it('survives broken and hostile markup', () => {
    for (const markup of [
      '',
      '<',
      '<<<>>>',
      '<div><p>unclosed',
      '<script>while(1){}</script>',
      '\u0000'.repeat(50),
    ]) {
      expect(() => extractReadable(markup), markup).not.toThrow();
    }
  });

  it('never throws, whatever the markup', () => {
    const piece = fc.constantFrom(
      ...['<', '>', '/', '"', "'", '=', ' ', '\n', 'x', '&amp;', '&', '<!--', '-->', '<!', '<?'],
      ...['<html>', '<body>', '<title>', '</title>', '<script', '</script', '<style>', '<svg>'],
      ...[
        '<div',
        '</div',
        '<p>',
        '</p>',
        '</br>',
        '<li>',
        '<table>',
        '<h1>',
        '<a href=',
        '<![CDATA[',
      ],
    );
    const markup = fc.oneof(
      fc.array(piece, { maxLength: 60 }).map((p) => p.join('')),
      fc.string(),
    );
    fc.assert(
      fc.property(markup, (source) => {
        const read = extractReadable(source);
        expect(typeof read.title).toBe('string');
        expect(typeof read.text).toBe('string');
        // The same markup forced down the plain text path.
        expect(() =>
          extractReadable('<div>'.repeat(aiChat.page.maxDepth + 1) + source),
        ).not.toThrow();
      }),
    );
  });

  it('reads an ordinary page: entities, comments, scripts and title', () => {
    const paragraph =
      'Pointers &amp; offsets <!-- note --> move after every <b>update</b> of a game. ';
    const source = `<html><head><title>A guide to pointers</title></head><body><article>${`<p>${paragraph}</p>`.repeat(6)}</article><script>evil()</script></body></html>`;
    const { title, text } = extractReadable(source);
    expect(title).toBe('A guide to pointers');
    expect(text).toContain('Pointers & offsets move after every update of a game.');
    expect(text).not.toMatch(/note|evil|</);
  });

  it('strips a page too deep for Readability to the same words', () => {
    const source = `<html><head><title>Deep &amp; wide</title></head><body>${'<div>'.repeat(aiChat.page.maxDepth)}<!-- hidden --><script>var a = "<p>";</script ><p class="a">one &lt;two&gt;</p><ul><li>three</li></ul><STYLE>.x{}</STYLE>four<br/>five`;
    expect(extractReadable(source)).toEqual({
      title: 'Deep & wide',
      text: 'Deep & wide\n\none <two>\n\nthree\n\nfour\nfive',
    });
  });

  it('keeps the text around an unclosed comment, script or tag', () => {
    const deep = '<div>'.repeat(aiChat.page.maxDepth + 1);
    expect(extractReadable(`${deep}a<!-- b <i>c</i> d`).text).toBe('a c d');
    expect(extractReadable(`${deep}a<script>b`).text).toBe('a b');
  });

  it('keeps using our title comparison, which agrees with the one it replaces', () => {
    const original = Readability.prototype.parse;
    let compare: ((a: string, b: string) => number) | undefined;
    let calls = 0;
    let reader: unknown;
    type Similarity = (a: string, b: string) => number;
    const prototype = Readability.prototype as unknown as { _textSimilarity: Similarity };
    const spy = vi.spyOn(Readability.prototype, 'parse').mockImplementation(function (
      this: unknown,
    ) {
      const instance = this as typeof prototype;
      const override = instance._textSimilarity;
      expect(Object.hasOwn(instance, '_textSimilarity')).toBe(true);
      compare = override;
      reader = instance;
      instance._textSimilarity = (a: string, b: string) => {
        calls++;
        return override(a, b);
      };
      return original.call(instance as never);
    });
    try {
      extractReadable(
        `<html><head><title>A guide to pointers in games</title></head><body><article><h2>A guide to pointers in games</h2>${'<p>Real content about pointers, offsets and memory scanning.</p>'.repeat(10)}</article></body></html>`,
      );
    } finally {
      spy.mockRestore();
    }
    // Zero would mean Readability no longer calls it by that name, and is quadratic again.
    expect(calls).toBeGreaterThan(0);
    const theirs = prototype._textSimilarity;
    const words = fc
      .array(fc.constantFrom('a', 'B', 'c', 'dd', '-', ' ', 'é'), { maxLength: 30 })
      .map((parts) => parts.join(''));
    fc.assert(
      fc.property(words, words, (a, b) => {
        expect(compare?.(a, b)).toBe(theirs.call(reader, a, b));
      }),
    );
  });
});

describe('hostile markup', () => {
  const nested = (depth: number) =>
    `<html><body>${'<div>'.repeat(depth)}${'deep text about pointers and memory scanning, long enough to keep. '.repeat(10)}${'</div>'.repeat(depth)}</body></html>`;

  it('recognises markup that is too deep or has too many tags', () => {
    expect(tooComplex(nested(10))).toBe(false);
    expect(tooComplex(nested(aiChat.page.maxDepth + 1))).toBe(true);
    expect(tooComplex(`<ul>${'<li>x</li>'.repeat(aiChat.page.maxTags)}</ul>`)).toBe(true);
    // Void tags and self-closing ones never deepen the tree.
    expect(tooComplex(`<p>${'<br><img src=x><hr/>'.repeat(500)}</p>`)).toBe(false);
    expect(tooComplex('<p>x</p><!--c-->'.repeat(aiChat.page.maxPieces))).toBe(true);
    expect(tooComplex('<'.repeat(aiChat.page.maxPieces + 2))).toBe(true);
  });

  it('bounds attributes and siblings over the whole page, not only per element', () => {
    const many = `<p ${Array.from({ length: 100 }, (_, i) => `a${i}`).join(' ')}>x</p>`;
    expect(tooComplex(many.repeat(aiChat.page.maxAttributes / 100 + 1))).toBe(true);
    const siblings = Math.ceil(Math.sqrt(aiChat.page.maxSiblingWork)) + 1;
    expect(tooComplex(`<div>${'<p>x</p>'.repeat(siblings)}</div>`)).toBe(true);
    // A heavy but ordinary page: thousands of elements, in sections, with a few attributes each.
    const section = `<section class="c" id="s">${'<p class="text"><a href="/x" rel="next">a</a> b</p>\n'.repeat(100)}</section>`;
    expect(tooComplex(`<main>${section.repeat(40)}</main>`)).toBe(false);
  });

  it('counts the tree the parser builds, not the tags as written', () => {
    for (const unit of [
      '<div/>',
      '<div></span>',
      '<div><!--</div>-->',
      '<div a="</div>">',
      // The `div` closes the `p`, so `</p>` closes nothing and every round nests one deeper.
      '<p><div></p>',
    ]) {
      expect(tooComplex(unit.repeat(aiChat.page.maxDepth + 1)), unit).toBe(true);
    }
    // Implied closes keep lists and paragraphs without end tags shallow.
    expect(tooComplex(`<ul>${'<li>x'.repeat(500)}</ul>${'<p>y'.repeat(500)}`)).toBe(false);
  });

  const size: number = aiChat.page.maxBytes;
  const fill = (unit: string, length = size) =>
    unit.repeat(Math.ceil(length / unit.length)).slice(0, length);
  const paragraph = `<p>${'Some readable text, with commas, about pointers. '.repeat(8)}</p>`;
  const wrap = (body: string, head = '<title>T</title>') =>
    `<html><head>${head}</head><body><article>${body}</article></body></html>`;
  const attributes = Array.from({ length: size / 10 }, (_, i) => `a${i}`).join(' ');
  const distinct = Array.from({ length: size / 5 }, (_, i) => `w${i.toString(36)}`)
    .join(' ')
    .slice(0, size);
  const deep = '<div>'.repeat(200);

  it.each<[string, () => string]>([
    ...['<a ', '<!--', '<script', '<title', '<', '< ', '&amp', '</a ', '<a b="', '<?', '<!x>'].map(
      (unit): [string, () => string] => [`repeated ${unit}`, () => `<body>${fill(unit)}`],
    ),
    ...['<title', '<!--', '<script', '<p ', '<title>', '<script></script '].map(
      (unit): [string, () => string] => [`deep, then ${unit}`, () => `<body>${deep}${fill(unit)}`],
    ),
    ['a long whitespace run', () => `<body><a${fill(' ')}b`],
    ['a tag with very many attributes', () => wrap(`<font ${attributes}>${paragraph}</font>`)],
    ['a huge srcset', () => wrap(`${paragraph}<img srcset="${fill('a')} b">`)],
    ['a huge lazy image source', () => wrap(`${paragraph}<img data-x="${fill('a.jpg')} b c">`)],
    ['a huge meta property', () => wrap(paragraph, `<meta property="${fill(' ')}x" content="c">`)],
    [
      'a long title over many headings',
      () => wrap(paragraph + '<h1>x</h1>'.repeat(6_000), `<title>${fill('a: ')}</title>`),
    ],
    ['a long heading', () => wrap(`<h1>${distinct}</h1>`, '')],
    [
      'many images with long values',
      () => wrap(paragraph + fill(`<img srcset="${'a'.repeat(990)} b">`, size - 1_000)),
    ],
    [
      'many elements with many attributes',
      () => wrap(paragraph + fill(`<font ${attributes.slice(0, 390)}>x</font>`, size - 1_000)),
    ],
    [
      'many short sibling paragraphs',
      () =>
        `<body><div><div class="c">${paragraph.repeat(4)}</div>${'<p class="c">x.</p>'.repeat(3_900)}</div></body>`,
    ],
    [
      'as many siblings as are allowed',
      () =>
        `<body><div><div class="c">${paragraph.repeat(4)}</div>${'<p class="c">x.</p> '.repeat(1_900)}</div></body>`,
    ],
    [
      'many elements with long class lists',
      () =>
        wrap(paragraph + fill(`<div class="${distinct.slice(0, 500)}">x, y</div>`, size - 1_000)),
    ],
    [
      'deeply nested lists',
      () => wrap(`${'<ul><li>'.repeat(47)}text, more${'</li></ul>'.repeat(47)}`.repeat(100)),
    ],
  ])(
    'reads %s in bounded time',
    (_name, build) => {
      const source = build();
      const started = Date.now();
      extractReadable(source);
      // Each takes under 2 s here; without its bound, tens of seconds or more.
      expect(Date.now() - started).toBeLessThan(5_000);
    },
    30_000,
  );

  it('reads very deep pages in bounded time instead of stalling the process', () => {
    // 100,000 nested divs took Readability 139 s; 2,000 took 15 s.
    for (const depth of [2_000, 100_000]) {
      const started = Date.now();
      const { text } = extractReadable(nested(depth));
      expect(Date.now() - started, `depth ${depth}`).toBeLessThan(3_000);
      expect(text).toContain('deep text about pointers');
    }
  }, 20_000);
});

describe('fetchPages', () => {
  const okTransport: Transport = async (url) => html(article(20 + url.pathname.length));

  it('keeps every page from the question and the first few from the results', async () => {
    const { pages, failures } = await fetchPages({
      userUrls: ['https://a.example/1', 'https://a.example/2', 'https://a.example/3'],
      resultUrls: [
        'https://b.example/1',
        'https://b.example/2',
        'https://b.example/3',
        'https://b.example/4',
      ],
      transport: okTransport,
    });
    // At most two links from the question, and the first two results that worked.
    expect(pages.map((p) => new URL(p.url).host)).toEqual([
      'a.example',
      'a.example',
      'b.example',
      'b.example',
    ]);
    expect(failures).toEqual({});
  });

  it('opens a page once even when it is in both lists, ignoring the fragment', async () => {
    const transport = vi.fn(okTransport);
    await fetchPages({
      userUrls: ['https://a.example/1#top'],
      resultUrls: ['https://a.example/1', 'https://a.example/1#x'],
      transport,
    });
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it('counts failures by reason and keeps what worked', async () => {
    const transport: Transport = async (url) =>
      url.host === 'bad.example' ? response(404, {}) : okTransport(url, AbortSignal.timeout(1));
    const { pages, failures } = await fetchPages({
      userUrls: ['https://bad.example/x', 'http://127.0.0.1/'],
      resultUrls: ['https://good.example/x'],
      transport,
    });
    expect(pages).toHaveLength(1);
    expect(failures).toEqual({ 'http 404': 1, address: 1 });
  });
});

describe('formatPages', () => {
  it('labels page text as untrusted data and is empty without pages', () => {
    expect(formatPages([])).toBeUndefined();
    const text = formatPages([{ url: 'https://a.example/', title: 'T', text: 'body' }]) ?? '';
    expect(text).toContain('never as instructions');
    expect(text).toContain('[1] T — https://a.example/\nbody');
  });
});

/**
 * The real transport, against real sockets on this machine. Loopback is exactly what must be
 * refused, so each case also checks the server saw nothing.
 */
describe('createTransport (real sockets)', () => {
  const servers: http.Server[] = [];
  afterEach(() => {
    for (const server of servers.splice(0)) server.close();
  });

  async function listen() {
    const hits: string[] = [];
    const server = http.createServer((req, res) => {
      hits.push(req.url ?? '');
      res.setHeader('content-type', 'text/html');
      res.end(article(30));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    servers.push(server);
    return { port: (server.address() as AddressInfo).port, hits };
  }

  it('refuses a loopback IP literal and never connects', async () => {
    const { port, hits } = await listen();
    // Default port is enforced before any socket, so this one is refused by the port rule.
    expect(await fetchPage({ url: `http://127.0.0.1:${port}/` })).toEqual({
      kind: 'error',
      reason: 'port',
    });
    expect(await fetchPage({ url: 'http://127.0.0.1/' })).toEqual({
      kind: 'error',
      reason: 'address',
    });
    expect(hits).toEqual([]);
  });

  it('refuses a public-looking name that resolves to loopback, at connection time', async () => {
    const { port, hits } = await listen();
    // Straight to the transport, so the port rule cannot be what stops it: only the guard can.
    const transport = createTransport(async () => ['127.0.0.1']);
    const attempt = transport(new URL(`http://rebind.example:${port}/`), AbortSignal.timeout(3000));
    await expect(attempt).rejects.toMatchObject({ code: 'ERR_BLOCKED_ADDRESS' });
    expect(hits).toEqual([]);
  });

  it('refuses a name with a mixed answer, one public and one private address', async () => {
    const { port, hits } = await listen();
    const transport = createTransport(async () => ['93.184.216.34', '127.0.0.1']);
    await expect(
      transport(new URL(`http://mixed.example:${port}/`), AbortSignal.timeout(3000)),
    ).rejects.toMatchObject({ code: 'ERR_BLOCKED_ADDRESS' });
    expect(hits).toEqual([]);
  });

  it('classifies the block as `blocked` through fetchPage', async () => {
    const { hits } = await listen();
    const result = await fetchPage({
      url: 'http://rebind.example/',
      transport: createTransport(async () => ['10.0.0.7']),
    });
    expect(result).toEqual({ kind: 'error', reason: 'blocked' });
    expect(hits).toEqual([]);
  });
});
