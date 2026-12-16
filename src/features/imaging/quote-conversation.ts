import { limits } from './config.js';
import { ImagingError, messages } from './errors.js';
import type { Fetcher } from './fetch.js';
import { messageFont, quoteFont } from './fonts.js';
import { type Frames, sampleGroups } from './frames.js';
import { cleanName, type MessageSnapshot } from './message.js';
import {
  blendLayer,
  downloadAvatar,
  drawGlow,
  encodeQuoteFrames,
  fitSize,
  type Layer,
  makeMotes,
  metaText,
  motePosition,
  portrait,
  type QuoteOptions,
  type QuoteParts,
  type QuoteResult,
  quoteCard,
  quoteText,
  renderText,
  seedOf,
  shrinkTo,
  spoilerMarkup,
  stillFrame,
  themeBackground,
  tick,
} from './quote.js';
import { chainFits } from './quote-chain.js';
import { defaultQuoteTheme, hexRgb, type QuoteTheme, quoteThemes } from './quote-themes.js';
import type { Raster } from './raster.js';
import { escapeMarkup } from './text.js';

/** The conversation card, in pixels: one row per message, avatar on the left, oldest on top. */
export const conversationCard = {
  width: 640,
  minHeight: 320,
  paddingX: 40,
  paddingY: 38,
  avatarSize: 48,
  /** between the avatar and the text */
  gutter: 18,
  /** between the name line and the message text */
  headerGap: 9,
  /** between two messages */
  rowGap: 26,
  /** the message text's font sizes, largest first; the largest that keeps the card short wins */
  textSizes: [26, 24, 23, 22, 21, 20, 19, 18, 17, 16],
  nameSize: 16,
  metaSize: 12,
  /** the card grows up to this height before the text shrinks */
  targetHeight: 720,
  /** the faint thread joining the avatars, stopping this far short of each */
  threadWidth: 2,
  threadAlpha: 0.45,
  threadInset: 2,
  /** the thin ring around each avatar, in the theme's meta colour */
  ringAlpha: 0.55,
  /** the faint quotation mark in the top right corner */
  markSize: 180,
  markAlpha: 0.13,
  markTop: 8,
  /** room kept between the first name line and the mark */
  markGap: 12,
} as const;

const textLeft = conversationCard.paddingX + conversationCard.avatarSize + conversationCard.gutter;
export const conversationTextWidth = conversationCard.width - textLeft - conversationCard.paddingX;

/**
 * Pango markup of one message of a conversation: the text escaped, spoilers as bars, in the
 * theme's quote colour (no quotation marks: the card is a conversation, not one saying).
 */
export function conversationMarkup(text: string, theme: QuoteTheme): string {
  return `<span foreground="${theme.quote}">${spoilerMarkup(escapeMarkup(text), theme)}</span>`;
}

/**
 * The name line of a message: the display name in semibold, then `@handle  ·  year` (the handle
 * alone in the static theme) unless
 * `withMeta` is false (a long name leaves no room for it).
 */
export function conversationHeaderMarkup(
  entry: Pick<QuoteParts, 'name' | 'username' | 'createdTimestamp'>,
  theme: QuoteTheme,
  withMeta = true,
): string {
  const { metaSize } = conversationCard;
  const name = `<span foreground="${theme.signature}" weight="semibold">${escapeMarkup(cleanName(entry.name))}</span>`;
  if (!withMeta) return name;
  // the static theme shows the handle alone, as on its single quote
  const meta = theme.still
    ? `@${escapeMarkup(cleanName(entry.username).replace(/^@+/, ''))}`
    : metaText(entry.username, entry.createdTimestamp);
  return `${name}<span foreground="${theme.meta}" size="${metaSize * 1024}" letter_spacing="400">   ${meta}</span>`;
}

/**
 * The name line, at most `maxWidth` wide: without the handle when both do not fit, shrunk when the
 * name alone does not.
 */
async function renderHeader(
  entry: QuoteParts,
  theme: QuoteTheme,
  maxWidth: number = conversationTextWidth,
): Promise<Raster> {
  const font = messageFont(conversationCard.nameSize);
  const full = await renderText(conversationHeaderMarkup(entry, theme), font, { align: 'left' });
  const header =
    full.width <= maxWidth
      ? full
      : await renderText(conversationHeaderMarkup(entry, theme, false), font, { align: 'left' });
  return shrinkTo(header, { width: maxWidth, height: 40 });
}

/**
 * How far right of the raster's left edge the first line of wrapped text starts. A text raster is
 * cut to its ink, so a later line reaching further left (an italic descender) pushes the first
 * one right; drawing the raster this much further left lines every first line up with the names.
 */
export function firstLineInset(raster: Raster, lineHeight: number): number {
  const rows = Math.min(raster.height, Math.max(1, Math.round(lineHeight)));
  for (let x = 0; x < raster.width; x++) {
    for (let y = 0; y < rows; y++) {
      if ((raster.data[(y * raster.width + x) * 4 + 3] ?? 0) > 0) return x;
    }
  }
  return 0;
}

interface Size {
  width: number;
  height: number;
}

/** Where each row of a conversation goes. */
export interface ConversationLayout {
  height: number;
  rows: { top: number; height: number; textTop: number }[];
}

/**
 * Stacks the rows (each as tall as its name line and text, at least as tall as the avatar),
 * centred vertically on a card at least `minHeight` tall.
 */
export function layoutConversation(
  rows: readonly { header: Size; text: Size }[],
): ConversationLayout {
  const { paddingY, avatarSize, headerGap, rowGap, minHeight } = conversationCard;
  const heights = rows.map((row) =>
    Math.max(avatarSize, row.header.height + headerGap + row.text.height),
  );
  const content = heights.reduce((sum, h) => sum + h, 0) + rowGap * Math.max(0, rows.length - 1);
  const height = Math.max(minHeight, content + 2 * paddingY);
  let top = Math.round((height - content) / 2);
  const placed = rows.map((row, i) => {
    const rowHeight = heights[i] ?? avatarSize;
    const at = { top, height: rowHeight, textTop: top + row.header.height + headerGap };
    top += rowHeight + rowGap;
    return at;
  });
  return { height, rows: placed };
}

/** One frame of the conversation loop: how much of each message shows, oldest first. */
export interface ConversationFrame {
  delay: number;
  time: number;
  /** opacity of each message, 0 to 1 */
  shown: number[];
}

/** Frames each message takes to fade in, and how long each of them shows. */
const fadeInFrames = 3;
const fadeInDelay = 80;

/**
 * The loop for `count` messages: it starts on the finished card (held about 3 seconds, so a still
 * preview shows the whole conversation), fades it out, then brings the messages back one after
 * another, oldest first, each with a short pause after it.
 */
export function conversationTimeline(count: number): ConversationFrame[] {
  const frames: ConversationFrame[] = [];
  let time = 0;
  const push = (delay: number, shown: number[]) => {
    frames.push({ delay, time, shown });
    time += delay;
  };
  const all = (a: number) => Array.from({ length: count }, () => a);
  // fewer, longer frames than the single quote: a conversation card is up to twice as tall
  for (let i = 0; i < 9; i++) push(320, all(1));
  for (let i = 0; i < 3; i++) push(80, all(1 - (i + 1) / 3));
  push(280, all(0));
  for (let m = 0; m < count; m++) {
    for (let i = 0; i < fadeInFrames; i++) {
      const a = (i + 1) / fadeInFrames;
      // the last frame of each message holds a moment before the next one comes in
      const delay = i === fadeInFrames - 1 && m < count - 1 ? 420 : fadeInDelay;
      push(
        delay,
        Array.from({ length: count }, (_, j) => (j < m ? 1 : j === m ? a : 0)),
      );
    }
  }
  return frames;
}

/**
 * The most pixels (width x height x frames) a conversation encodes: the card at `targetHeight`
 * through the whole loop of the longest chain, about 12.9 million. The text shrinks to keep the card
 * within `targetHeight`, which holds for ordinary text, but the widest the chain limits allow (600
 * wide glyphs on 16 lines, wrapped) reaches 870-940 px with the bundled fonts (1330 with a system
 * font's widest glyph), and a card can grow to `limits.maxPageHeight`: a card taller than
 * `targetHeight` gets fewer, longer frames.
 */
export const conversationPixels =
  conversationCard.width *
  conversationCard.targetHeight *
  conversationTimeline(limits.quoteChainMessages).length;

/**
 * The loop for `count` messages on a card `height` tall: `conversationTimeline`, sampled evenly
 * down to the frames that fit `conversationPixels` (`sampleGroups`; each group shows its longest
 * frame, a hold or a pause, for as long as the whole group). Worked out before drawing, so no frame
 * is drawn to be dropped.
 */
export function conversationPlan(count: number, height: number): ConversationFrame[] {
  const full = conversationTimeline(count);
  const fit = Math.max(1, Math.floor(conversationPixels / (conversationCard.width * height)));
  if (full.length <= fit) return full;
  // Each group of consecutive frames shows its longest (the last of equals) for the whole group: the
  // holds and pauses stay and the fades between them go, so no message sits half faded through a
  // pause and the loop plays as long. It starts on the finished card (the first frames hold it) and
  // the last group shows its last frame, so it also ends on it.
  const groups = sampleGroups(full.length, fit);
  return groups.map((group, index) => {
    const frames = group.map((page) => full[page]).filter((frame) => frame !== undefined);
    const last = frames[frames.length - 1];
    const shown =
      index === groups.length - 1 && last
        ? last
        : frames.reduce((best, frame) => (frame.delay >= best.delay ? frame : best));
    return {
      delay: frames.reduce((sum, frame) => sum + frame.delay, 0),
      time: frames[0]?.time ?? shown.time,
      shown: shown.shown,
    };
  });
}

/**
 * A circular cut of a square RGB portrait, as RGBA with a soft edge and a thin ring of `ring` (at
 * `ringAlpha`) just inside it, so a dark avatar still shows on a dark card.
 */
function circleAvatar(
  rgb: Buffer,
  size: number,
  ring: readonly [number, number, number],
  ringAlpha: number,
): Raster {
  const data = Buffer.alloc(size * size * 4);
  const r = size / 2;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const d = Math.hypot(x + 0.5 - r, y + 0.5 - r);
      const a = Math.min(1, Math.max(0, r - d + 0.5));
      // 1.5 px wide, fading in and out over a pixel
      const band = Math.min(1, Math.max(0, 1.5 - Math.abs(r - 1.25 - d))) * ringAlpha;
      const o = (y * size + x) * 4;
      const s = (y * size + x) * 3;
      for (let c = 0; c < 3; c++) {
        const v = rgb[s + c] ?? 0;
        data[o + c] = Math.round(v + ((ring[c] ?? 0) - v) * band);
      }
      data[o + 3] = Math.round(a * 255);
    }
  }
  return { data, width: size, height: size };
}

/** Draws the RGBA `src` over the RGBA `dest` at (left, top), alpha included ("over"). */
function paste(dest: Raster, src: Raster, left: number, top: number): void {
  for (let y = 0; y < src.height; y++) {
    const dy = top + y;
    if (dy < 0 || dy >= dest.height) continue;
    for (let x = 0; x < src.width; x++) {
      const dx = left + x;
      if (dx < 0 || dx >= dest.width) continue;
      const s = (y * src.width + x) * 4;
      const sa = (src.data[s + 3] ?? 0) / 255;
      if (sa === 0) continue;
      const o = (dy * dest.width + dx) * 4;
      const da = (dest.data[o + 3] ?? 0) / 255;
      const a = sa + da * (1 - sa);
      for (let c = 0; c < 3; c++) {
        const sc = src.data[s + c] ?? 0;
        const dc = dest.data[o + c] ?? 0;
        dest.data[o + c] = Math.round((sc * sa + dc * da * (1 - sa)) / a);
      }
      dest.data[o + 3] = Math.round(a * 255);
    }
  }
}

/** A solid vertical bar of `color` at `alpha`, into the RGBA `dest`. */
function drawBar(
  dest: Raster,
  bar: { left: number; top: number; width: number; height: number },
  color: readonly [number, number, number],
  alpha: number,
): void {
  for (let y = Math.max(0, bar.top); y < Math.min(dest.height, bar.top + bar.height); y++) {
    for (let x = Math.max(0, bar.left); x < Math.min(dest.width, bar.left + bar.width); x++) {
      const o = (y * dest.width + x) * 4;
      dest.data[o] = color[0];
      dest.data[o + 1] = color[1];
      dest.data[o + 2] = color[2];
      dest.data[o + 3] = Math.round(alpha * 255);
    }
  }
}

/**
 * Draws a reply chain as one conversation card and encodes it as a looping GIF that starts on the
 * finished card. `entries` run oldest first. Throws the `quoteText` errors of any message, a
 * `quoteTooLong` when they go over the chain limits together, and `outputTooBig`.
 */
export async function composeConversation(
  entries: readonly QuoteParts[],
  options: QuoteOptions = {},
): Promise<QuoteResult> {
  const { signal } = options;
  const maxBytes = options.maxBytes ?? limits.outputBytes;
  const theme: QuoteTheme = quoteThemes[options.theme ?? defaultQuoteTheme];
  const texts = entries.map((entry) => quoteText(entry.text, entry.names));
  if (texts.length === 0) throw new ImagingError(messages.quoteNoText);
  if (texts.length > limits.quoteChainMessages || !chainFits(texts)) {
    throw new ImagingError(messages.quoteTooLong);
  }
  signal?.throwIfAborted();
  const { width, avatarSize, textSizes, targetHeight, paddingX } = conversationCard;

  // the static theme is plain: Noto Sans, no quotation mark, one still frame
  const still = theme.still === true;
  const textFont = still ? messageFont : quoteFont;
  // the mark sits in the top right corner: the first name line stops short of it
  const mark = still
    ? null
    : await renderText(
        `<span foreground="${theme.signature}">“</span>`,
        quoteFont(conversationCard.markSize),
      );
  const markLeft = mark ? width - mark.width - paddingX / 2 : width;
  const headers = await Promise.all(
    entries.map((entry, i) =>
      renderHeader(
        entry,
        theme,
        i === 0 && mark
          ? Math.min(conversationTextWidth, markLeft - conversationCard.markGap - textLeft)
          : conversationTextWidth,
      ),
    ),
  );
  signal?.throwIfAborted();

  // the largest text size that keeps the card within `targetHeight`; the smallest when none does
  const markups = texts.map((text) => conversationMarkup(text, theme));
  const rendered = new Map<number, Raster[]>();
  const renderAll = async (size: number) => {
    const hit = rendered.get(size);
    if (hit) return hit;
    const rasters = await Promise.all(
      markups.map((markup) =>
        renderText(markup, textFont(size), { width: conversationTextWidth, align: 'left' }),
      ),
    );
    rendered.set(size, rasters);
    return rasters;
  };
  const { index } = await fitSize(textSizes, { width, height: targetHeight }, async (size) => {
    const rasters = await renderAll(size);
    const layout = layoutConversation(
      rasters.map((text, i) => ({ header: headers[i] ?? text, text })),
    );
    return { width, height: layout.height };
  });
  const textSize = textSizes[index] ?? textSizes[textSizes.length - 1] ?? 16;
  const textRasters = await Promise.all(
    (await renderAll(textSize)).map((raster) =>
      shrinkTo(raster, { width: conversationTextWidth, height: limits.maxPageHeight }),
    ),
  );
  signal?.throwIfAborted();

  const layout = layoutConversation(
    textRasters.map((text, i) => ({ header: headers[i] ?? text, text })),
  );
  const height = Math.min(layout.height, limits.maxPageHeight);
  const [base, avatars] = await Promise.all([
    themeBackground(theme, width, height),
    Promise.all(
      entries.map(async (entry) =>
        circleAvatar(
          await portrait(entry.avatar, avatarSize, theme),
          avatarSize,
          hexRgb(theme.meta),
          conversationCard.ringAlpha,
        ),
      ),
    ),
  ]);
  signal?.throwIfAborted();
  if (mark) {
    blendLayer(
      base,
      { width, height },
      { ...mark, left: markLeft, top: conversationCard.markTop },
      () => conversationCard.markAlpha,
    );
  }

  // Each message is one layer: its avatar, name line, text and the thread up to the one above,
  // running from avatar to avatar.
  const threadColor = hexRgb(theme.meta);
  const { threadInset } = conversationCard;
  const layers: Layer[] = layout.rows.map((row, i) => {
    const above = layout.rows[i - 1];
    const threadTop = above ? above.top + avatarSize + threadInset : row.top;
    const top = Math.min(threadTop, row.top);
    const layer: Raster = {
      data: Buffer.alloc(width * (row.top + row.height - top) * 4),
      width,
      height: row.top + row.height - top,
    };
    if (above) {
      drawBar(
        layer,
        {
          left: paddingX + avatarSize / 2 - conversationCard.threadWidth / 2,
          top: threadTop - top,
          width: conversationCard.threadWidth,
          height: row.top - threadInset - threadTop,
        },
        threadColor,
        conversationCard.threadAlpha,
      );
    }
    const avatar = avatars[i];
    if (avatar) paste(layer, avatar, paddingX, row.top - top);
    const header = headers[i];
    if (header) paste(layer, header, textLeft, row.top - top);
    const text = textRasters[i];
    if (text) paste(layer, text, textLeft - firstLineInset(text, textSize), row.textTop - top);
    return { ...layer, left: 0, top };
  });

  const frames = still
    ? stillFrame(base, { width, height }, layers)
    : await drawConversationFrames(
        base,
        { width, height },
        layers,
        theme,
        seedOf(entries.map((entry, i) => `${entry.username}\n${texts[i]}`).join('\n')),
        signal,
      );
  return encodeQuoteFrames(frames, maxBytes, signal, options.deadline);
}

/** Draws every frame of the conversation loop into one RGBA strip. */
async function drawConversationFrames(
  base: Buffer,
  size: Size,
  layers: readonly Layer[],
  theme: QuoteTheme,
  seed: number,
  signal?: AbortSignal,
): Promise<Frames> {
  const timeline = conversationPlan(layers.length, size.height);
  const total = timeline.reduce((sum, frame) => sum + frame.delay, 0);
  const frameBytes = base.length;
  const data = Buffer.alloc(frameBytes * timeline.length);
  const motes = makeMotes(seed, 28);
  const scaleY = size.height / quoteCard.height;
  for (const [page, frame] of timeline.entries()) {
    signal?.throwIfAborted();
    const out = data.subarray(page * frameBytes, (page + 1) * frameBytes);
    base.copy(out);
    for (const [i, layer] of layers.entries()) {
      const a = frame.shown[i] ?? 0;
      if (a <= 0) continue;
      // a message settles into place as it appears
      const lift = Math.round((1 - a) * 6);
      blendLayer(out, size, { ...layer, top: layer.top + lift }, () => a);
    }
    const t = frame.time / total;
    for (const mote of motes) {
      const p = motePosition(mote, t);
      drawGlow(out, size, theme.dust, {
        x: p.x,
        y: p.y * scaleY,
        radius: mote.radius,
        alpha: p.alpha * 0.8,
      });
    }
    await tick();
  }
  return {
    data,
    width: size.width,
    pageHeight: size.height,
    pages: timeline.length,
    delay: timeline.map((frame) => frame.delay),
    loop: 0,
  };
}

/**
 * Checks every text first (so nothing is downloaded for a chain that cannot be drawn), downloads
 * the avatars best effort (each distinct URL once; a failure draws the placeholder) and draws the
 * conversation. `snapshots` run oldest first; take them with `avatarSize: 128`.
 */
export async function renderConversation(
  snapshots: readonly MessageSnapshot[],
  options: {
    fetch: Fetcher;
    signal?: AbortSignal;
    deadline?: number;
    theme?: QuoteOptions['theme'];
  },
): Promise<QuoteResult> {
  const texts = snapshots.map((snapshot) => quoteText(snapshot.message.content, snapshot.names));
  if (!chainFits(texts)) throw new ImagingError(messages.quoteTooLong);
  const downloads = new Map<string, Promise<Buffer | null>>();
  const avatarOf = (url: string | null) => {
    if (url === null) return Promise.resolve(null);
    let download = downloads.get(url);
    if (!download) {
      download = downloadAvatar(url, { fetch: options.fetch, signal: options.signal });
      downloads.set(url, download);
    }
    return download;
  };
  const avatars = await Promise.all(snapshots.map((s) => avatarOf(s.author.avatarUrl)));
  options.signal?.throwIfAborted();
  return composeConversation(
    snapshots.map((snapshot, i) => ({
      name: snapshot.author.name,
      username: snapshot.author.username,
      createdTimestamp: snapshot.createdTimestamp,
      text: snapshot.message.content,
      names: snapshot.names,
      avatar: avatars[i] ?? null,
    })),
    {
      signal: options.signal,
      deadline: options.deadline,
      ...(options.theme ? { theme: options.theme } : {}),
    },
  );
}
