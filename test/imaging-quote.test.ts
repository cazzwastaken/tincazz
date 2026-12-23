import * as fc from 'fast-check';
import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';
import { limits } from '../src/features/imaging/config.js';
import { ImagingError, messages } from '../src/features/imaging/errors.js';
import { type Fetcher, sniffImage } from '../src/features/imaging/fetch.js';
import { ensureFonts, quoteFont } from '../src/features/imaging/fonts.js';
import type { MessageSnapshot } from '../src/features/imaging/message.js';
import {
  avatarFade,
  type Band,
  composeQuote,
  fitSize,
  layoutQuote,
  lineBands,
  makeMotes,
  metaMarkup,
  minLineHeight,
  motePosition,
  type QuoteParts,
  quoteBox,
  quoteCard,
  quoteMarkup,
  quoteText,
  quoteTimeline,
  quoteYear,
  renderQuote,
  signatureMarkup,
  slant,
  wipeCoverage,
  wipeHead,
} from '../src/features/imaging/quote.js';
import { quoteThemes } from '../src/features/imaging/quote-themes.js';
import { type MentionNames, noMentionNames } from '../src/features/imaging/text.js';
import { makePng } from './support/images.js';

function rejects(fn: () => unknown, message: string): void {
  let caught: unknown;
  try {
    fn();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(ImagingError);
  expect((caught as Error).message).toBe(message);
}

describe('quoteText', () => {
  it('strips markdown and resolves mentions', () => {
    const names: MentionNames = {
      users: new Map([['1', 'ace']]),
      roles: new Map(),
      channels: new Map([['2', 'general']]),
    };
    expect(quoteText('**hey** <@1>, see <#2> <:wave:123>', names)).toBe(
      'hey @ace, see #general :wave:',
    );
  });

  it('returns plain text, not markup', () => {
    expect(quoteText('a <b> & c', noMentionNames)).toBe('a <b> & c');
  });

  it('blocks out spoilers, mentions inside them too, keeping their spaces', () => {
    const names: MentionNames = {
      users: new Map([['1', 'ace']]),
      roles: new Map(),
      channels: new Map(),
    };
    const text = quoteText('the end is ||Bruce <@1> dies|| ok', names);
    expect(text).toBe('the end is █████ ████ ████ ok');
    expect(text).not.toMatch(/Bruce|ace|dies/);
  });

  it('collapses spaces and drops blank lines', () => {
    expect(quoteText('  a   b \n\n\n  c\t\td  ', noMentionNames)).toBe('a b\nc d');
  });

  it('throws when nothing is left', () => {
    rejects(() => quoteText('', noMentionNames), messages.quoteNoText);
    rejects(() => quoteText('  \n \n ', noMentionNames), messages.quoteNoText);
    rejects(() => quoteText('****', noMentionNames), messages.quoteNoText);
  });

  it('accepts exactly the limits and refuses one more', () => {
    const chars = 'a'.repeat(limits.quoteChars);
    expect(quoteText(chars, noMentionNames)).toBe(chars);
    rejects(() => quoteText(`${chars}b`, noMentionNames), messages.quoteTooLong);
    const lines = Array.from({ length: limits.quoteLines }, (_, i) => `line ${i}`);
    expect(quoteText(lines.join('\n'), noMentionNames).split('\n')).toHaveLength(limits.quoteLines);
    rejects(() => quoteText([...lines, 'more'].join('\n'), noMentionNames), messages.quoteTooLong);
  });

  it('counts emoji as one character each (code points)', () => {
    const text = '😀'.repeat(limits.quoteChars);
    expect(quoteText(text, noMentionNames)).toBe(text);
  });

  it('refuses a long text instead of cutting it', () => {
    rejects(() => quoteText('word '.repeat(200), noMentionNames), messages.quoteTooLong);
    rejects(() => quoteText('x\n'.repeat(30), noMentionNames), messages.quoteTooLong);
  });

  it('refuses a text the message cleaner cut even when it would collapse under the limit', () => {
    // 700 characters that collapse to "a b": the cleaner cuts at 600 and drops the "b"
    rejects(() => quoteText(`a${' '.repeat(700)}b`, noMentionNames), messages.quoteTooLong);
    // more than 12 lines, mostly blank: the cleaner drops the last ones
    rejects(() => quoteText(`a${'\n'.repeat(20)}b`, noMentionNames), messages.quoteTooLong);
  });

  it('keeps an ellipsis the author typed', () => {
    expect(quoteText('well…', noMentionNames)).toBe('well…');
  });
});

describe('markup', () => {
  it('wraps the quote in curly quotes and escapes it', () => {
    const markup = quoteMarkup('a <b> & c');
    expect(markup).toContain('“a &lt;b&gt; &amp; c”');
    expect(markup).not.toContain('<b>');
  });

  it('draws spoiler blocks as a bar of letters in the bar colour', () => {
    const markup = quoteMarkup('x ███ y');
    expect(markup).not.toContain('█');
    expect(markup).toMatch(/<span foreground="(#\w+)" background="\1">nnn<\/span>/);
  });

  it('signs with an em dash and a cleaned, escaped name', () => {
    expect(signatureMarkup('a<b>\nc')).toContain('— a&lt;b&gt; c<');
  });

  it('writes the static theme plainly: no quotation marks, "- Name" in italics, the handle alone', () => {
    const still = quoteThemes.static;
    const markup = quoteMarkup('a <b>', still);
    expect(markup).toContain('a &lt;b&gt;');
    expect(markup).not.toContain('“');
    expect(signatureMarkup('Cirq', still)).toContain('- Cirq<');
    const meta = metaMarkup('@cixq.', Date.UTC(2025, 0, 1), still);
    expect(meta).toContain('@cixq.<');
    expect(meta).not.toContain('2025');
  });

  it('slants a raster to the right, top rows furthest, without losing pixels', async () => {
    // a 2 px wide bar, 20 px tall: slanted, its top sits right of its bottom
    const width = 2;
    const height = 20;
    const data = Buffer.alloc(width * height * 4, 255);
    const out = await slant({ data, width, height });
    expect(out.height).toBe(height);
    expect(out.width).toBeGreaterThan(width);
    const leftmost = (y: number) => {
      for (let x = 0; x < out.width; x++)
        if ((out.data[(y * out.width + x) * 4 + 3] ?? 0) > 128) return x;
      return -1;
    };
    expect(leftmost(0)).toBeGreaterThan(leftmost(height - 1));
    expect(leftmost(height - 1)).toBeGreaterThanOrEqual(0);
  });

  it('shows the handle and the UTC year', () => {
    const markup = metaMarkup('@cazz', Date.UTC(2025, 11, 31, 23, 59));
    expect(markup).toContain('@cazz');
    expect(markup).not.toContain('@@');
    expect(markup).toContain('2025');
    expect(quoteYear(Date.UTC(2027, 0, 1))).toBe(2027);
    expect(quoteYear(Number.NaN)).toBe(new Date().getUTCFullYear());
  });
});

describe('fitSize', () => {
  const sizes = [40, 32, 24, 16, 12];
  const measure = async (size: number) => ({ width: size * 10, height: size * 3 });

  it('picks the largest size that fits', async () => {
    expect(await fitSize(sizes, { width: 300, height: 100 }, measure)).toEqual({
      index: 2,
      fits: true,
    });
    expect(await fitSize(sizes, { width: 1000, height: 1000 }, measure)).toEqual({
      index: 0,
      fits: true,
    });
  });

  it('reports the smallest when nothing fits', async () => {
    expect(await fitSize(sizes, { width: 10, height: 10 }, measure)).toEqual({
      index: 4,
      fits: false,
    });
  });

  it('measures only a few sizes', async () => {
    const spy = vi.fn(measure);
    await fitSize(quoteCard.quoteSizes, { width: 200, height: 60 }, spy);
    expect(spy.mock.calls.length).toBeLessThanOrEqual(
      Math.ceil(Math.log2(quoteCard.quoteSizes.length)) + 1,
    );
  });
});

describe('layoutQuote', () => {
  const inside = (box: { left: number; top: number; width: number; height: number }) => {
    expect(box.left).toBeGreaterThanOrEqual(0);
    expect(box.top).toBeGreaterThanOrEqual(0);
    expect(box.left + box.width).toBeLessThanOrEqual(quoteCard.width);
    expect(box.top + box.height).toBeLessThanOrEqual(quoteCard.height);
  };

  it('centres the stack in the column', () => {
    const layout = layoutQuote(
      { width: 200, height: 100 },
      { width: 120, height: 40 },
      { width: 100, height: 14 },
    );
    const centre = quoteCard.columnLeft + quoteCard.columnWidth / 2;
    for (const box of [layout.quote, layout.signature, layout.meta]) {
      expect(Math.abs(box.left + box.width / 2 - centre)).toBeLessThanOrEqual(1);
      inside(box);
    }
    expect(layout.signature.top).toBeGreaterThan(layout.quote.top + layout.quote.height);
    expect(layout.meta.top).toBeGreaterThan(layout.signature.top + layout.signature.height);
    const top = layout.quote.top;
    const bottom = quoteCard.height - (layout.meta.top + layout.meta.height);
    expect(Math.abs(top - bottom)).toBeLessThanOrEqual(1);
  });

  it('keeps oversized boxes on the card', () => {
    const layout = layoutQuote(
      { width: 5000, height: 5000 },
      { width: 5000, height: 300 },
      { width: 5000, height: 300 },
    );
    for (const box of [layout.quote, layout.signature, layout.meta]) inside(box);
  });

  it('leaves the quote room for the signature and meta line', () => {
    const box = quoteBox({ width: 100, height: 40 }, { width: 100, height: 16 });
    const layout = layoutQuote(box, { width: 100, height: 40 }, { width: 100, height: 16 });
    expect(layout.quote.top).toBeGreaterThanOrEqual(quoteCard.padding);
    expect(layout.meta.top + layout.meta.height).toBeLessThanOrEqual(
      quoteCard.height - quoteCard.padding,
    );
  });
});

describe('quoteTimeline', () => {
  const timeline = quoteTimeline();

  it('starts on the finished card, held about 2.5 seconds', () => {
    const first = timeline[0];
    expect(first).toMatchObject({ quote: 1, reveal: 1, signature: 1, time: 0 });
    let held = 0;
    for (const frame of timeline) {
      if (frame.quote !== 1 || frame.reveal !== 1 || frame.signature !== 1) break;
      held += frame.delay;
    }
    expect(held).toBeGreaterThanOrEqual(2400);
    expect(held).toBeLessThanOrEqual(2800);
  });

  it('has 30 to 45 frames, fades out, writes the quote back and signs', () => {
    expect(timeline.length).toBeGreaterThanOrEqual(30);
    expect(timeline.length).toBeLessThanOrEqual(45);
    expect(timeline.some((f) => f.quote === 0)).toBe(true);
    const reveals = timeline.filter((f) => f.reveal > 0 && f.reveal < 1).map((f) => f.reveal);
    expect(reveals.length).toBeGreaterThan(5);
    expect(reveals).toEqual([...reveals].sort((a, b) => a - b));
    // the signature comes back only after the quote is written
    const back = timeline.findIndex((f, i) => i > 12 && f.signature > 0);
    expect(timeline[back]?.reveal).toBe(1);
  });

  it('times frames by their delays', () => {
    for (const [i, frame] of timeline.entries()) {
      if (i === 0) continue;
      const prev = timeline[i - 1];
      expect(frame.time).toBe((prev?.time ?? 0) + (prev?.delay ?? 0));
    }
  });
});

describe('dust motes', () => {
  it('are deterministic and loop seamlessly', () => {
    const motes = makeMotes(42);
    expect(makeMotes(42)).toEqual(motes);
    for (const mote of motes) {
      const start = motePosition(mote, 0);
      const end = motePosition(mote, 1);
      expect(end.x).toBeCloseTo(start.x, 6);
      expect(end.y).toBeCloseTo(start.y, 6);
      expect(end.alpha).toBeCloseTo(start.alpha, 6);
      for (let t = 0; t < 1; t += 0.05) {
        const p = motePosition(mote, t);
        expect(p.alpha).toBeGreaterThanOrEqual(0);
        expect(p.alpha).toBeLessThanOrEqual(1);
      }
    }
  });
});

describe('lineBands and the writing wipe', () => {
  // two lines of ink (rows 10-19 and 30-39) and an i-dot (rows 24-25) above the second
  const alpha = (x: number, y: number) =>
    (y >= 10 && y <= 19 && x >= 5 && x <= 50) ||
    (y >= 30 && y <= 39 && x >= 20 && x <= 60) ||
    (y >= 24 && y <= 25 && x === 30)
      ? 255
      : 0;
  const bands = lineBands(alpha, { width: 70, height: 50 }, 5);

  it('finds the lines, joins the dot to its line and covers every row', () => {
    expect(bands).toHaveLength(2);
    expect(bands[0]).toMatchObject({ top: 0, left: 5, right: 50 });
    expect(bands[1]).toMatchObject({ left: 20, right: 60, bottom: 49 });
    expect((bands[1]?.top ?? 0) - (bands[0]?.bottom ?? 0)).toBe(1);
  });

  it('finds every line of real text, dots and quote marks joined to their lines', async () => {
    await ensureFonts();
    for (const size of [14, 28, 42]) {
      const { data, info } = await sharp({
        text: { text: '“we are\nin a room\nmore ice', font: quoteFont(size), rgba: true, dpi: 72 },
      })
        .raw()
        .toBuffer({ resolveWithObject: true });
      const found = lineBands(
        (x, y) => data[(y * info.width + x) * 4 + 3] ?? 0,
        info,
        minLineHeight(size),
      );
      expect(found).toHaveLength(3);
    }
  });

  it('treats blank text as one band', () => {
    expect(lineBands(() => 0, { width: 10, height: 10 }, 3)).toEqual([
      { top: 0, bottom: 9, left: 0, right: 9 },
    ]);
  });

  it('writes the lines in order', () => {
    const b: Band[] = bands;
    expect(wipeHead(b, 0)).toBeNull();
    expect(wipeHead(b, 1)).toBeNull();
    expect(wipeCoverage(null, 1, 1, 60)).toBe(1);
    expect(wipeCoverage(null, 0, 0, 5)).toBe(0);
    const early = wipeHead(b, 0.2);
    const late = wipeHead(b, 0.8);
    expect(early?.band).toBe(0);
    expect(late?.band).toBe(1);
    expect(wipeCoverage(late, 0.8, 0, 50)).toBe(1);
    expect(wipeCoverage(early, 0.2, 1, 20)).toBe(0);
    // the edge is soft: coverage falls off to the right of the head
    const head = { band: 0, x: 30 };
    expect(wipeCoverage(head, 0.5, 0, 5)).toBe(1);
    expect(wipeCoverage(head, 0.5, 0, 20)).toBeGreaterThan(0);
    expect(wipeCoverage(head, 0.5, 0, 20)).toBeLessThan(1);
    expect(wipeCoverage(head, 0.5, 0, 31)).toBe(0);
  });
});

describe('avatarFade', () => {
  it('is solid on the left and fades to nothing at the avatar edge', () => {
    expect(avatarFade(0)).toBe(1);
    expect(avatarFade(quoteCard.avatarSize)).toBe(0);
    let last = 1;
    for (let x = 0; x <= quoteCard.avatarSize; x += 8) {
      expect(avatarFade(x)).toBeLessThanOrEqual(last);
      last = avatarFade(x);
    }
  });

  it('holds the avatar longer with a later fade start, and never brightens', async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 0, max: quoteCard.avatarSize }),
        fc.double({ min: 0, max: 0.9, noNaN: true }),
        fc.double({ min: 0, max: 0.9, noNaN: true }),
        (x, a, b) => {
          const [early, late] = a <= b ? [a, b] : [b, a];
          expect(avatarFade(x, late)).toBeGreaterThanOrEqual(avatarFade(x, early));
          expect(avatarFade(x, late)).toBeLessThanOrEqual(1);
        },
      ),
    );
    expect(avatarFade(quoteCard.avatarSize * 0.45, 0.5)).toBe(1);
  });
});

const parts = (over: Partial<QuoteParts> = {}): QuoteParts => ({
  name: 'cazz',
  username: 'cazzwastaken',
  createdTimestamp: Date.UTC(2026, 5, 1),
  text: 'ship it, we fix it in prod',
  names: noMentionNames,
  avatar: null,
  ...over,
});

async function framePixels(gif: Buffer, page: number) {
  return sharp(gif, { page, pages: 1 }).raw().toBuffer({ resolveWithObject: true });
}

/** The brightest pixel (max channel) inside a rectangle of a decoded frame. */
function brightest(
  frame: { data: Buffer; info: { width: number; channels: number } },
  box: { left: number; top: number; width: number; height: number },
): number {
  let max = 0;
  for (let y = box.top; y < box.top + box.height; y++) {
    for (let x = box.left; x < box.left + box.width; x++) {
      const o = (y * frame.info.width + x) * frame.info.channels;
      max = Math.max(max, frame.data[o] ?? 0, frame.data[o + 1] ?? 0, frame.data[o + 2] ?? 0);
    }
  }
  return max;
}

const column = {
  left: quoteCard.columnLeft,
  top: 0,
  width: quoteCard.columnWidth,
  height: quoteCard.height,
};

describe('composeQuote', () => {
  it('renders a looping animated GIF whose first frame shows the quote', async () => {
    const avatar = await makePng({ width: 512, height: 512 });
    const result = await composeQuote(parts({ avatar }));
    expect(sniffImage(result.gif)).toBe('gif');
    expect(result.step).toBe(0);
    const meta = await sharp(result.gif).metadata();
    expect(meta.width).toBe(quoteCard.width);
    expect(meta.height).toBe(quoteCard.height);
    expect(meta.pages).toBe(quoteTimeline().length);
    expect(meta.loop).toBe(0);
    expect(meta.delay?.[0]).toBeGreaterThanOrEqual(200);

    const first = await framePixels(result.gif, 0);
    expect(brightest(first, column)).toBeGreaterThan(220);
    // the avatar is greyscale: its red came out grey on the left
    const o = (160 * first.info.width + 40) * first.info.channels;
    const [r, g, b] = [first.data[o] ?? 0, first.data[o + 1] ?? 0, first.data[o + 2] ?? 0];
    expect(Math.abs(r - g)).toBeLessThan(12);
    expect(Math.abs(g - b)).toBeLessThan(12);
    expect(r).toBeGreaterThan(20);
    // and it has faded to black by the avatar's right edge
    const edge = (160 * first.info.width + quoteCard.avatarSize - 2) * first.info.channels;
    expect(first.data[edge] ?? 0).toBeLessThan(20);

    // the blank frame between fading out and writing back has no text
    const blank = quoteTimeline().findIndex((f) => f.quote === 0);
    const empty = await framePixels(result.gif, blank);
    expect(brightest(empty, column)).toBeLessThan(240);
  }, 30_000);

  it('draws the static theme as one still frame of the finished card', async () => {
    const avatar = await makePng({ width: 512, height: 512 });
    const result = await composeQuote(parts({ avatar }), { theme: 'static' });
    expect(sniffImage(result.gif)).toBe('gif');
    expect(result.pages).toBe(1);
    const meta = await sharp(result.gif).metadata();
    expect(meta.width).toBe(quoteCard.width);
    expect(meta.height).toBe(quoteCard.height);
    expect(meta.pages ?? 1).toBe(1);
    const frame = await framePixels(result.gif, 0);
    expect(brightest(frame, column)).toBeGreaterThan(220);
    // a greyscale avatar on the left, faded to black by its right edge
    const o = (160 * frame.info.width + 40) * frame.info.channels;
    const [r, g, b] = [frame.data[o] ?? 0, frame.data[o + 1] ?? 0, frame.data[o + 2] ?? 0];
    expect(Math.abs(r - g)).toBeLessThan(12);
    expect(Math.abs(g - b)).toBeLessThan(12);
    expect(r).toBeGreaterThan(20);
    const edge = (160 * frame.info.width + quoteCard.avatarSize - 2) * frame.info.channels;
    expect(frame.data[edge] ?? 0).toBeLessThan(20);
    // and no dust: the column's corners stay black
    const corner = (6 * frame.info.width + quoteCard.width - 6) * frame.info.channels;
    expect(frame.data[corner] ?? 0).toBeLessThan(8);
  }, 30_000);

  it('draws the placeholder when there is no avatar or it does not decode', async () => {
    for (const avatar of [null, Buffer.from('not an image')]) {
      const result = await composeQuote(parts({ avatar }));
      const first = await framePixels(result.gif, 0);
      expect(brightest(first, { left: 100, top: 100, width: 100, height: 100 })).toBeGreaterThan(
        20,
      );
    }
  }, 30_000);

  it('fits the longest quote and a long name on the card', async () => {
    // exactly the limit, ending in a word too long for one line
    const words = 'Lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor '
      .repeat(4)
      .slice(0, limits.quoteChars - 60);
    const text = `${words}${'W'.repeat(60)}`;
    expect([...text]).toHaveLength(limits.quoteChars);
    const result = await composeQuote(
      parts({ text, name: 'W'.repeat(40), username: 'w'.repeat(40) }),
    );
    expect(sniffImage(result.gif)).toBe('gif');
    const first = await framePixels(result.gif, 0);
    expect(first.info.width).toBe(quoteCard.width);
    expect(first.info.height).toBe(quoteCard.height);
    expect(brightest(first, column)).toBeGreaterThan(220);
  }, 30_000);

  it('draws multi-line quotes with emoji and spoilers', async () => {
    const result = await composeQuote(
      parts({ text: 'roses are red 🌹\n||secret||\nand so are you 🤖' }),
    );
    expect(sniffImage(result.gif)).toBe('gif');
  }, 30_000);

  it('throws the text errors before drawing', async () => {
    await expect(composeQuote(parts({ text: '' }))).rejects.toThrow(messages.quoteNoText);
    await expect(composeQuote(parts({ text: 'a'.repeat(400) }))).rejects.toThrow(
      messages.quoteTooLong,
    );
  });

  it('steps down to cheaper encodes, then gives up', async () => {
    const full = await composeQuote(parts());
    const squeezed = await composeQuote(parts(), { maxBytes: full.gif.length - 1 });
    expect(squeezed.step).toBeGreaterThan(0);
    expect(squeezed.gif.length).toBeLessThan(full.gif.length);
    await expect(composeQuote(parts(), { maxBytes: 1000 })).rejects.toThrow(messages.outputTooBig);
  }, 60_000);

  it('stops when the signal aborts', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(composeQuote(parts(), { signal: controller.signal })).rejects.toThrow();
  });
});

const avatarUrl = 'https://cdn.discordapp.com/avatars/1/abc.png?size=512';

const snapshot = (
  over: Partial<MessageSnapshot['author']> = {},
  content = 'hi',
): MessageSnapshot => ({
  author: { name: 'cazz', username: 'cazz', color: null, avatarUrl, ...over },
  createdTimestamp: 0,
  message: { attachments: [], embeds: [], stickers: [], content },
  names: noMentionNames,
});

function fetcher(routes: Record<string, () => Response>): Fetcher {
  return vi.fn(async (input: string | URL | Request) => {
    const route = routes[String(input)];
    if (!route) throw new Error(`unexpected fetch ${String(input)}`);
    return route();
  }) as unknown as Fetcher;
}

describe('renderQuote', () => {
  it('downloads the avatar and draws the poster', async () => {
    const avatar = await makePng({ width: 128, height: 128 });
    const fetch = fetcher({ [avatarUrl]: () => new Response(new Uint8Array(avatar)) });
    const result = await renderQuote(snapshot(), { fetch });
    expect(sniffImage(result.gif)).toBe('gif');
    expect(fetch).toHaveBeenCalledTimes(1);
  }, 30_000);

  it('checks the text before downloading anything', async () => {
    const fetch = fetcher({});
    await expect(renderQuote(snapshot({}, '   '), { fetch })).rejects.toThrow(messages.quoteNoText);
    await expect(renderQuote(snapshot({}, 'x'.repeat(300)), { fetch })).rejects.toThrow(
      messages.quoteTooLong,
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it('falls back to the placeholder when the avatar download fails or is off the allowlist', async () => {
    const failing = fetcher({ [avatarUrl]: () => new Response('nope', { status: 404 }) });
    expect(sniffImage((await renderQuote(snapshot(), { fetch: failing })).gif)).toBe('gif');
    const none = fetcher({});
    const result = await renderQuote(snapshot({ avatarUrl: 'https://evil.com/a.png' }), {
      fetch: none,
    });
    expect(sniffImage(result.gif)).toBe('gif');
    expect(none).not.toHaveBeenCalled();
  }, 30_000);
});

describe('a quote ending in an ellipsis', () => {
  it('is not mistaken for a cut one at the line cap', () => {
    const raw = ['a', '', 'b', '', 'c', '', 'd', '', 'e', '', 'f', 'g…'].join('\n');
    expect(quoteText(raw, noMentionNames)).toBe('a\nb\nc\nd\ne\nf\ng…');
  });
});
