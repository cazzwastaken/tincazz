/**
 * The looks a quote can take. A theme sets the background (one colour or a gradient), the text
 * colours, how the avatar is drawn and the colour of the dust. Every text colour keeps a WCAG
 * contrast of at least 4.5 against every background stop (`test/quote-themes.test.ts`).
 */

/** How the avatar is drawn: greyscale, mapped onto two colours, or in its own colours. */
export type AvatarTreatment =
  | { kind: 'greyscale' }
  | { kind: 'duotone'; shadow: string; highlight: string }
  | { kind: 'colour'; saturation: number };

export interface QuoteTheme {
  label: string;
  /**
   * background colours, evenly spaced from the top left corner to the bottom right one; a single
   * colour is a solid background
   */
  background: readonly string[];
  quote: string;
  signature: string;
  meta: string;
  /** a spoiler is a bar of this colour, drawn as both text and background so nothing shows */
  spoiler: string;
  avatar: AvatarTreatment;
  /** which side the avatar sits on; it fades towards the text */
  avatarSide: 'left' | 'right';
  /**
   * fraction of the avatar's width it stays fully drawn before fading (`quoteCard.fadeStart`
   * when left out); light themes keep more of it, or a light portrait melts into the card
   */
  fadeStart?: number;
  /** the dust motes and the writing nib: `lighten` on dark backgrounds, `darken` on light ones */
  dust: { color: readonly [number, number, number]; blend: 'lighten' | 'darken' };
  /** the placeholder portrait of a member without an avatar: a figure on a backdrop */
  placeholder: { figure: string; backdrop: string };
  /**
   * one still frame of the finished card in a plain look: Noto Sans text without quotation marks,
   * `- Name` in italics and the handle alone, no dust or writing
   */
  still?: true;
}

export const quoteThemes = {
  classic: {
    label: 'Classic',
    background: ['#000000'],
    quote: '#f3f0ea',
    signature: '#e6e1d6',
    meta: '#8c8c8c',
    spoiler: '#2e2e2e',
    avatar: { kind: 'greyscale' },
    avatarSide: 'left',
    dust: { color: [226, 192, 122], blend: 'lighten' },
    placeholder: { figure: '#5a5a5a', backdrop: '#1a1a1a' },
  },
  light: {
    label: 'Light',
    background: ['#fbfaf8', '#eceae6'],
    quote: '#1d1d1f',
    signature: '#2c2c30',
    meta: '#5f5f66',
    spoiler: '#2c2c30',
    // greyscale, but its lightest grey stays below the card so the portrait keeps its edge
    avatar: { kind: 'duotone', shadow: '#141416', highlight: '#d6d4cf' },
    avatarSide: 'left',
    fadeStart: 0.5,
    dust: { color: [150, 150, 158], blend: 'darken' },
    placeholder: { figure: '#f7f7f8', backdrop: '#c9c9cf' },
  },
  paper: {
    label: 'Paper',
    background: ['#f6eedd', '#e9dcc1'],
    quote: '#3b2a1a',
    signature: '#5a3d22',
    meta: '#6e5a43',
    spoiler: '#3b2a1a',
    avatar: { kind: 'duotone', shadow: '#2b1d10', highlight: '#f6eedd' },
    avatarSide: 'left',
    dust: { color: [150, 110, 60], blend: 'darken' },
    placeholder: { figure: '#f6eedd', backdrop: '#cdb893' },
  },
  sunset: {
    label: 'Sunset',
    background: ['#2a0f3f', '#6b1d4f', '#9a2f3e'],
    quote: '#fff4ea',
    signature: '#ffe0c2',
    meta: '#f4c9d6',
    spoiler: '#1c0a2a',
    avatar: { kind: 'colour', saturation: 1 },
    avatarSide: 'left',
    dust: { color: [255, 196, 140], blend: 'lighten' },
    placeholder: { figure: '#c0708a', backdrop: '#4a1a4a' },
  },
  ocean: {
    label: 'Ocean',
    background: ['#04172e', '#0a3a5c', '#0b5560'],
    quote: '#effbff',
    signature: '#bdf0ff',
    meta: '#9cc9d9',
    spoiler: '#021020',
    avatar: { kind: 'duotone', shadow: '#03142a', highlight: '#9fe8ff' },
    avatarSide: 'right',
    dust: { color: [150, 230, 255], blend: 'lighten' },
    placeholder: { figure: '#5fb3cf', backdrop: '#0a2c48' },
  },
  aurora: {
    label: 'Aurora',
    background: ['#120b2e', '#2c1a5e', '#0e4a4f'],
    quote: '#f3efff',
    signature: '#b9f7d6',
    meta: '#b3a9db',
    spoiler: '#0a0620',
    avatar: { kind: 'colour', saturation: 0.9 },
    avatarSide: 'right',
    dust: { color: [170, 255, 210], blend: 'lighten' },
    placeholder: { figure: '#8f84d8', backdrop: '#251a50' },
  },
  mint: {
    label: 'Mint',
    background: ['#f1fbf6', '#d3f1e3'],
    quote: '#0f3b2c',
    signature: '#145040',
    meta: '#3d6a5a',
    spoiler: '#0f3b2c',
    avatar: { kind: 'duotone', shadow: '#0b3326', highlight: '#bfe6d4' },
    avatarSide: 'right',
    fadeStart: 0.5,
    dust: { color: [60, 140, 110], blend: 'darken' },
    placeholder: { figure: '#f1fbf6', backdrop: '#9fd3bd' },
  },
  neon: {
    label: 'Neon',
    background: ['#07040f', '#170a2c'],
    quote: '#fff0fb',
    signature: '#ff6ad5',
    meta: '#5ee7ff',
    spoiler: '#3d2160',
    avatar: { kind: 'duotone', shadow: '#12052a', highlight: '#ff5fd2' },
    avatarSide: 'left',
    dust: { color: [94, 231, 255], blend: 'lighten' },
    placeholder: { figure: '#ff6ad5', backdrop: '#2a1145' },
  },
  static: {
    label: 'Static',
    background: ['#000000'],
    quote: '#ffffff',
    signature: '#ffffff',
    meta: '#8c8c8c',
    spoiler: '#2e2e2e',
    avatar: { kind: 'greyscale' },
    avatarSide: 'left',
    // unused: a still card has no dust
    dust: { color: [226, 192, 122], blend: 'lighten' },
    placeholder: { figure: '#5a5a5a', backdrop: '#1a1a1a' },
    still: true,
  },
} as const satisfies Record<string, QuoteTheme>;

export type QuoteThemeName = keyof typeof quoteThemes;

/** Theme names in menu order; the first is the default. */
export const quoteThemeNames = Object.keys(quoteThemes) as QuoteThemeName[];

export const defaultQuoteTheme: QuoteThemeName = 'classic';

export function isQuoteThemeName(value: string): value is QuoteThemeName {
  return Object.hasOwn(quoteThemes, value);
}

/** The theme after `name` in menu order, wrapping around. */
export function nextQuoteTheme(name: QuoteThemeName): QuoteThemeName {
  const index = quoteThemeNames.indexOf(name);
  return quoteThemeNames[(index + 1) % quoteThemeNames.length] ?? defaultQuoteTheme;
}

/** A random theme other than `current`; `random` returns a number in [0, 1). */
export function randomQuoteTheme(
  current: QuoteThemeName,
  random: () => number = Math.random,
): QuoteThemeName {
  const others = quoteThemeNames.filter((name) => name !== current);
  const pick = Math.min(others.length - 1, Math.max(0, Math.floor(random() * others.length)));
  return others[pick] ?? defaultQuoteTheme;
}

/** `#rrggbb` as `[r, g, b]`, 0 to 255. */
export function hexRgb(hex: string): [number, number, number] {
  const value = Number.parseInt(hex.slice(1), 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

/** WCAG 2 relative luminance of a `#rrggbb` colour. */
export function relativeLuminance(hex: string): number {
  const [r, g, b] = hexRgb(hex).map((channel) => {
    const c = channel / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG 2 contrast ratio of two `#rrggbb` colours, 1 to 21. */
export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => y - x) as [
    number,
    number,
  ];
  return (hi + 0.05) / (lo + 0.05);
}
