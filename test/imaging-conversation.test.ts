import * as fc from 'fast-check';
import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';
import { limits } from '../src/features/imaging/config.js';
import { messages } from '../src/features/imaging/errors.js';
import { type Fetcher, sniffImage } from '../src/features/imaging/fetch.js';
import type { MessageSnapshot } from '../src/features/imaging/message.js';
import type { QuoteParts } from '../src/features/imaging/quote.js';
import {
  composeConversation,
  conversationCard,
  conversationHeaderMarkup,
  conversationMarkup,
  conversationPixels,
  conversationPlan,
  conversationTimeline,
  firstLineInset,
  layoutConversation,
  renderConversation,
} from '../src/features/imaging/quote-conversation.js';
import { quoteThemeNames, quoteThemes } from '../src/features/imaging/quote-themes.js';
import { noMentionNames } from '../src/features/imaging/text.js';
import { makePng } from './support/images.js';

const entry = (over: Partial<QuoteParts> = {}): QuoteParts => ({
  name: 'cazz',
  username: 'cazzwastaken',
  createdTimestamp: Date.UTC(2026, 5, 1),
  text: 'who pushed to main on a friday',
  names: noMentionNames,
  avatar: null,
  ...over,
});

describe('conversation markup', () => {
  it('escapes the text and bars spoilers, without quotation marks', () => {
    const markup = conversationMarkup('a <b> & ██', quoteThemes.classic);
    expect(markup).toContain('a &lt;b&gt; &amp; ');
    expect(markup).not.toContain('█');
    expect(markup).not.toContain('“');
  });

  it('shows the name, then the handle and year unless there is no room', () => {
    const header = conversationHeaderMarkup(entry({ name: 'a<b>' }), quoteThemes.ocean);
    expect(header).toContain('a&lt;b&gt;');
    expect(header).toContain('@cazzwastaken');
    expect(header).toContain('2026');
    expect(header).toContain(quoteThemes.ocean.signature);
    expect(conversationHeaderMarkup(entry(), quoteThemes.ocean, false)).not.toContain('@');
  });

  it('shows the handle alone, without the year, in the static theme', () => {
    const header = conversationHeaderMarkup(entry(), quoteThemes.static);
    expect(header).toContain('@cazzwastaken<');
    expect(header).not.toContain('2026');
  });
});

describe('layoutConversation', () => {
  it('stacks rows top to bottom without overlap, centred on a card at least 320 tall', async () => {
    const size = fc.record({
      width: fc.integer({ min: 1, max: 600 }),
      height: fc.integer({ min: 1, max: 400 }),
    });
    await fc.assert(
      fc.property(
        fc.array(fc.record({ header: size, text: size }), { minLength: 1, maxLength: 5 }),
        (rows) => {
          const layout = layoutConversation(rows);
          expect(layout.height).toBeGreaterThanOrEqual(conversationCard.minHeight);
          let bottom = 0;
          for (const [i, row] of layout.rows.entries()) {
            const input = rows[i];
            if (!input) throw new Error('row');
            expect(row.top).toBeGreaterThanOrEqual(bottom);
            expect(row.height).toBeGreaterThanOrEqual(conversationCard.avatarSize);
            expect(row.textTop + input.text.height).toBeLessThanOrEqual(row.top + row.height);
            bottom = row.top + row.height;
          }
          expect(bottom).toBeLessThanOrEqual(layout.height);
          const top = layout.rows[0]?.top ?? 0;
          expect(Math.abs(top - (layout.height - bottom))).toBeLessThanOrEqual(1);
        },
      ),
    );
  });
});

describe('conversationTimeline', () => {
  it('starts on the whole conversation and brings the messages back oldest first', () => {
    for (let count = 2; count <= limits.quoteChainMessages; count++) {
      const timeline = conversationTimeline(count);
      expect(timeline[0]?.shown).toEqual(Array.from({ length: count }, () => 1));
      let held = 0;
      for (const frame of timeline) {
        if (frame.shown.some((a) => a < 1)) break;
        held += frame.delay;
      }
      expect(held).toBeGreaterThanOrEqual(2500);
      expect(timeline.length).toBeLessThanOrEqual(30);
      // once blank, a message never shows before the ones above it are whole
      const blank = timeline.findIndex((f) => f.shown.every((a) => a === 0));
      expect(blank).toBeGreaterThan(0);
      for (const frame of timeline.slice(blank)) {
        for (let i = 1; i < count; i++) {
          if ((frame.shown[i] ?? 0) > 0) expect(frame.shown[i - 1]).toBe(1);
        }
      }
      expect(timeline[timeline.length - 1]?.shown).toEqual(Array.from({ length: count }, () => 1));
      for (const [i, frame] of timeline.entries()) {
        const prev = timeline[i - 1];
        if (prev) expect(frame.time).toBe(prev.time + prev.delay);
      }
    }
  });
});

describe('conversationPlan', () => {
  const total = (frames: readonly { delay: number }[]) =>
    frames.reduce((sum, frame) => sum + frame.delay, 0);

  it('keeps the whole loop on a card up to the target height', () => {
    for (let count = 1; count <= limits.quoteChainMessages; count++) {
      expect(conversationPlan(count, conversationCard.targetHeight)).toEqual(
        conversationTimeline(count),
      );
    }
    expect(conversationPixels).toBe(
      conversationCard.width *
        conversationCard.targetHeight *
        conversationTimeline(limits.quoteChainMessages).length,
    );
  });

  it('samples a taller card down to the pixel bound, playing as long and ending finished', async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 1, max: limits.quoteChainMessages }),
        fc.integer({ min: conversationCard.minHeight, max: limits.maxPageHeight }),
        (count, height) => {
          const plan = conversationPlan(count, height);
          const full = conversationTimeline(count);
          expect(plan.length * conversationCard.width * height).toBeLessThanOrEqual(
            Math.max(conversationPixels, conversationCard.width * height),
          );
          expect(total(plan)).toBe(total(full));
          // it starts and ends on the whole conversation, and never holds a message half faded
          // through a pause
          expect(plan[0]?.shown).toEqual(full[0]?.shown);
          expect(plan.at(-1)?.shown.every((a) => a === 1)).toBe(true);
          for (const frame of plan) {
            if (frame.delay >= 400) expect(frame.shown.every((a) => a === 0 || a === 1)).toBe(true);
          }
        },
      ),
    );
    const tallest = conversationPlan(limits.quoteChainMessages, limits.maxPageHeight);
    expect(tallest.length).toBe(
      Math.floor(conversationPixels / (conversationCard.width * limits.maxPageHeight)),
    );
  });
});

describe('composeConversation', () => {
  it.each(quoteThemeNames)(
    'draws a 3-message conversation in %s',
    async (theme) => {
      const avatar = await makePng({ width: 128, height: 128 });
      const result = await composeConversation(
        [entry({ avatar }), entry({ name: 'Tin', text: 'not me ||ok|| 😭' }), entry({ avatar })],
        { theme },
      );
      expect(sniffImage(result.gif)).toBe('gif');
      expect(result.step).toBe(0);
      const meta = await sharp(result.gif).metadata();
      expect(meta.width).toBe(conversationCard.width);
      // the static theme is one still frame of the finished card
      const still = 'still' in quoteThemes[theme];
      expect(meta.pages ?? 1).toBe(still ? 1 : conversationTimeline(3).length);
      expect(meta.loop).toBe(0);
    },
    30_000,
  );

  it('draws the longest chain the limits allow, within the size limits', async () => {
    const avatar = await makePng({ width: 128, height: 128 });
    const per = limits.quoteChainChars / limits.quoteChainMessages;
    const text = 'Lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod '
      .repeat(4)
      .slice(0, per);
    const result = await composeConversation(
      Array.from({ length: limits.quoteChainMessages }, () =>
        entry({ avatar, text, name: 'W'.repeat(32), username: 'w'.repeat(32) }),
      ),
    );
    expect(result.gif.length).toBeLessThanOrEqual(limits.outputBytes);
    const meta = await sharp(result.gif).metadata();
    expect((meta.height ?? 0) / (meta.pages ?? 1)).toBeLessThanOrEqual(limits.maxPageHeight);
  }, 60_000);

  it('keeps the widest text the chain limits allow within the pixel bound', async () => {
    // 600 of the widest glyphs on 16 lines: wrapped, the card can pass the target height
    const lines = [4, 3, 3, 3, 3];
    const per = limits.quoteChainChars / limits.quoteChainMessages;
    const texts = lines.map((count) => {
      const long = Math.floor((per - (count - 1)) / count);
      return Array.from({ length: count }, (_, i) =>
        '@'.repeat(i === count - 1 ? per - (count - 1) - long * (count - 1) : long),
      ).join('\n');
    });
    expect(texts.join('').replaceAll('\n', '').length).toBe(
      limits.quoteChainChars - (limits.quoteChainLines - limits.quoteChainMessages),
    );
    const result = await composeConversation(
      texts.map((text) => entry({ text, name: 'W'.repeat(32), username: 'w'.repeat(32) })),
    );
    const meta = await sharp(result.gif).metadata();
    const pageHeight = meta.pageHeight ?? meta.height ?? 0;
    // past the target height, so the loop was sampled down before drawing
    expect(pageHeight).toBeGreaterThan(conversationCard.targetHeight);
    expect(result.pages).toBe(conversationPlan(limits.quoteChainMessages, pageHeight).length);
    expect(result.pages).toBeLessThan(conversationTimeline(limits.quoteChainMessages).length);
    expect(conversationCard.width * pageHeight * result.pages).toBeLessThanOrEqual(
      conversationPixels,
    );
  }, 60_000);

  it('refuses a chain over its limits, and any message the single quote would refuse', async () => {
    const long = 'a'.repeat(limits.quoteChars);
    await expect(
      composeConversation([entry({ text: long }), entry({ text: long }), entry({ text: long })]),
    ).rejects.toThrow(messages.quoteTooLong);
    await expect(
      composeConversation(Array.from({ length: limits.quoteChainMessages + 1 }, () => entry())),
    ).rejects.toThrow(messages.quoteTooLong);
    await expect(composeConversation([entry(), entry({ text: '  ' })])).rejects.toThrow(
      messages.quoteNoText,
    );
    await expect(composeConversation([])).rejects.toThrow(messages.quoteNoText);
  });

  it('steps down the encode ladder, then gives up', async () => {
    const entries = [entry(), entry({ name: 'Tin' })];
    const full = await composeConversation(entries);
    const squeezed = await composeConversation(entries, { maxBytes: full.gif.length - 1 });
    expect(squeezed.step).toBeGreaterThan(0);
    await expect(composeConversation(entries, { maxBytes: 1000 })).rejects.toThrow(
      messages.outputTooBig,
    );
  }, 60_000);
});

describe('renderConversation', () => {
  const avatarUrl = (id: string) => `https://cdn.discordapp.com/avatars/${id}/a.png?size=128`;
  const snapshot = (id: string, content: string): MessageSnapshot => ({
    author: { name: id, username: id, color: null, avatarUrl: avatarUrl(id) },
    createdTimestamp: 0,
    message: { attachments: [], embeds: [], stickers: [], content },
    names: noMentionNames,
  });

  it('downloads each distinct avatar once', async () => {
    const png = await makePng({ width: 64, height: 64 });
    const fetch = vi.fn(async () => new Response(new Uint8Array(png))) as unknown as Fetcher;
    const result = await renderConversation(
      [snapshot('1', 'a'), snapshot('2', 'b'), snapshot('1', 'c')],
      { fetch },
    );
    expect(sniffImage(result.gif)).toBe('gif');
    expect(fetch).toHaveBeenCalledTimes(2);
  }, 30_000);

  it('checks every text before downloading anything', async () => {
    const fetch = vi.fn() as unknown as Fetcher;
    await expect(
      renderConversation([snapshot('1', 'a'), snapshot('2', '')], { fetch }),
    ).rejects.toThrow(messages.quoteNoText);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('firstLineInset', () => {
  /** A transparent raster with one opaque pixel per `[x, y]`. */
  function inked(width: number, height: number, points: [number, number][]) {
    const data = Buffer.alloc(width * height * 4);
    for (const [x, y] of points) data[(y * width + x) * 4 + 3] = 255;
    return { data, width, height };
  }

  it('finds where the first line starts when a later line reaches further left', () => {
    // line one starts at x 3; a descender on line two reaches x 0
    expect(
      firstLineInset(
        inked(20, 60, [
          [3, 2],
          [9, 10],
          [0, 40],
        ]),
        26,
      ),
    ).toBe(3);
  });

  it('is 0 for a single line and for a blank raster', () => {
    expect(
      firstLineInset(
        inked(20, 20, [
          [0, 5],
          [7, 12],
        ]),
        26,
      ),
    ).toBe(0);
    expect(firstLineInset(inked(20, 20, []), 26)).toBe(0);
  });

  it('only ever looks at the first line', async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 19 }),
        fc.array(fc.tuple(fc.integer({ min: 0, max: 19 }), fc.integer({ min: 30, max: 59 }))),
        (start, later) => {
          expect(firstLineInset(inked(20, 60, [[start, 0], ...later]), 26)).toBe(start);
        },
      ),
    );
  });
});
