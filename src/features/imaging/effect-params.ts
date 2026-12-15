// Effect parameters: what an effect's optional value is (a colour, a whole number), how typed text
// becomes one, its default, its accepted values for error messages and its autocomplete
// suggestions. Prefix parsing, `/effect` and its autocomplete all go through this module.

export interface Rgb {
  r: number;
  g: number;
  b: number;
}

/**
 * The colour names an effect accepts (besides `#rgb` and `#rrggbb`), in suggestion order. The
 * values are picked to look good as tints, not copied from CSS. Keep the list at 25 at most, so
 * autocomplete shows all of them.
 */
const colourTable = {
  red: '#e53935',
  crimson: '#c2185b',
  orange: '#fb8c00',
  gold: '#d4a017',
  yellow: '#fdd835',
  lime: '#9ccc65',
  green: '#43a047',
  mint: '#3eb489',
  teal: '#00897b',
  cyan: '#00acc1',
  sky: '#4fc3f7',
  blue: '#1e88e5',
  navy: '#283593',
  indigo: '#5c6bc0',
  blurple: '#5865f2',
  purple: '#8e24aa',
  violet: '#9575cd',
  magenta: '#d81b60',
  pink: '#f06292',
  rose: '#ff6f91',
  brown: '#8d6e63',
  sepia: '#a47c48',
} as const;

export type ColourName = keyof typeof colourTable;
export const colourNames = Object.keys(colourTable) as ColourName[];

export interface ColourParam {
  kind: 'colour';
  default: ColourName | `#${string}`;
}

export interface IntegerParam {
  kind: 'integer';
  /** what the number is, in usage text: `?tile [count]` */
  name: string;
  min: number;
  max: number;
  default: number;
  /** offered by autocomplete when nothing matching was typed (default: min, default and max) */
  suggestions?: readonly number[];
}

export type EffectParam = ColourParam | IntegerParam;

/** A parsed, valid effect value, as carried by the image operation. */
export type EffectValue = { kind: 'colour'; rgb: Rgb } | { kind: 'integer'; amount: number };

/** What an effect's implementation receives for its parameter (`undefined` without one). */
export type ParamValue<P extends EffectParam | undefined> = P extends ColourParam
  ? Rgb
  : P extends IntegerParam
    ? number
    : undefined;

const hex = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/;

function rgbOfHex(digits: string): Rgb {
  const full = digits.length === 3 ? [...digits].map((d) => d + d).join('') : digits;
  return {
    r: Number.parseInt(full.slice(0, 2), 16),
    g: Number.parseInt(full.slice(2, 4), 16),
    b: Number.parseInt(full.slice(4, 6), 16),
  };
}

/** `#rrggbb` (lower case) of a colour. */
export function hexOf({ r, g, b }: Rgb): string {
  return `#${[r, g, b].map((c) => c.toString(16).padStart(2, '0')).join('')}`;
}

/**
 * A colour from a name in `colourNames`, `#rgb` or `#rrggbb` (the `#` may be left out of a
 * six-digit code that has a digit, like `ff8800`), in any case and with surrounding spaces.
 * Anything else is undefined.
 */
export function parseColour(input: string): Rgb | undefined {
  const text = input.trim().toLowerCase();
  if (Object.hasOwn(colourTable, text)) return rgbOfHex(colourTable[text as ColourName].slice(1));
  const match = hex.exec(text);
  const digits = match?.[1];
  // Without a `#`, a word made of hex letters (`bad`, `decade`) is a typo, not a colour.
  if (!digits || (!text.startsWith('#') && (digits.length === 3 || !/\d/.test(digits)))) {
    return undefined;
  }
  return rgbOfHex(digits);
}

/** A whole number written in plain digits with an optional sign (`+5`, `-45`), or undefined. */
function parseWhole(input: string): number | undefined {
  const text = input.trim();
  if (!/^[+-]?\d{1,9}$/.test(text)) return undefined;
  // `-0` is 0.
  return Number(text) + 0;
}

/**
 * The value part of text typed in `/effect`'s `value`: a suggestion's name as shown
 * (`red · #e53935 (default)`, `4 (default)`) is read as its value (`red`, `4`).
 */
export function valueTextOf(text: string): string {
  const cut = text.indexOf(choiceSeparator);
  return (cut >= 0 ? text.slice(0, cut) : text).replace(/\s*\(default\)\s*$/i, '').trim();
}

/** The name of a parameter in usage text: `colour`, or the integer's own name. */
export function paramName(param: EffectParam): string {
  return param.kind === 'colour' ? 'colour' : param.name;
}

/** The accepted values of a parameter, as one phrase for usage and error text. */
export function acceptedValues(param: EffectParam): string {
  if (param.kind === 'colour') {
    return `a colour name (${colourNames.join(', ')}) or a hex code like #ff8800`;
  }
  return `a whole number from ${param.min} to ${param.max}`;
}

/** A user's text, safe to show inside inline code in an error: no backticks, at most 24 characters. */
export function shownInput(input: string): string {
  const text = input.trim().replace(/`/g, "'");
  return [...text].length > 24 ? `${[...text].slice(0, 23).join('')}…` : text;
}

/**
 * Parses typed text as a value of `param`. The error names what was given and every accepted value.
 */
export function parseEffectValue(
  param: EffectParam,
  input: string,
): { value: EffectValue } | { error: string } {
  if (param.kind === 'colour') {
    const rgb = parseColour(input);
    if (rgb) return { value: { kind: 'colour', rgb } };
    return { error: `\`${shownInput(input)}\` is not a colour. Use ${acceptedValues(param)}.` };
  }
  const amount = parseWhole(input);
  if (amount !== undefined && amount >= param.min && amount <= param.max) {
    return { value: { kind: 'integer', amount } };
  }
  return {
    error: `\`${shownInput(input)}\` is not a valid ${param.name}. Use ${acceptedValues(param)}.`,
  };
}

/** The value an effect uses when none was given. */
export function defaultEffectValue(param: EffectParam): EffectValue {
  if (param.kind === 'integer') return { kind: 'integer', amount: param.default };
  const rgb = parseColour(param.default);
  if (!rgb) throw new Error(`invalid default colour ${param.default}`);
  return { kind: 'colour', rgb };
}

/**
 * What an implementation receives: the given value (which must be of the parameter's kind) or the
 * default. A value for an effect without a parameter is a programming error.
 */
export function resolveParamValue<P extends EffectParam | undefined>(
  param: P,
  value: EffectValue | undefined,
): ParamValue<P> {
  if (param === undefined) {
    if (value !== undefined) throw new Error('this effect takes no value');
    return undefined as ParamValue<P>;
  }
  const chosen = value ?? defaultEffectValue(param);
  if (chosen.kind !== param.kind) throw new Error(`expected a value of kind ${param.kind}`);
  return (chosen.kind === 'colour' ? chosen.rgb : chosen.amount) as ParamValue<P>;
}

/** Separates an autocomplete choice's parts as shown: `Deep fry · Filter`, `red · #e53935`. */
export const choiceSeparator = ' · ';

export interface ValueChoice {
  name: string;
  value: string;
}

/**
 * Autocomplete suggestions for a parameter, given what was typed so far: a valid typed value
 * first (a hex code, or a number in range), then the names or suggested numbers that start with
 * the text, then those that contain it. The start of a hex code (`#`, `#ff`) offers the named
 * colours' codes that begin with it. At most 25.
 */
export function paramSuggestions(param: EffectParam, typed: string): ValueChoice[] {
  const text = typed.trim().toLowerCase();
  const choices: ValueChoice[] = [];
  if (param.kind === 'colour') {
    const named = colourNames.map((name) => ({
      name: `${name}${choiceSeparator}${colourTable[name]}${name === param.default ? ' (default)' : ''}`,
      value: name as string,
    }));
    const rgb = parseColour(text);
    if (rgb && !Object.hasOwn(colourTable, text)) {
      choices.push({ name: hexOf(rgb), value: hexOf(rgb) });
    }
    if (/^#[0-9a-f]{0,5}$/.test(text)) {
      for (const name of colourNames) {
        const code = colourTable[name];
        if (code.startsWith(text))
          choices.push({ name: `${code}${choiceSeparator}${name}`, value: code });
      }
    }
    choices.push(...rankByText(named, (choice) => choice.value, text));
  } else {
    const suggested = [...new Set(param.suggestions ?? [param.min, param.default, param.max])]
      .filter((n) => n >= param.min && n <= param.max)
      .sort((a, b) => a - b);
    const typedNumber = parseWhole(text);
    if (typedNumber !== undefined && typedNumber >= param.min && typedNumber <= param.max) {
      choices.push({ name: numberLabel(param, typedNumber), value: String(typedNumber) });
    }
    const start = text.replace(/^\+/, '');
    for (const n of suggested) {
      if (n !== typedNumber && String(n).startsWith(start)) {
        choices.push({ name: numberLabel(param, n), value: String(n) });
      }
    }
  }
  return choices.slice(0, 25);
}

function numberLabel(param: IntegerParam, n: number): string {
  return n === param.default ? `${n} (default)` : String(n);
}

/**
 * Items whose keys start with `text` first, then those that contain it, each in their own order.
 * Empty text keeps every item.
 */
export function rankByText<T>(
  items: readonly T[],
  keys: (item: T) => string | string[],
  text: string,
): T[] {
  if (!text) return [...items];
  const starts: T[] = [];
  const contains: T[] = [];
  for (const item of items) {
    const list = [keys(item)].flat().map((k) => k.toLowerCase());
    if (list.some((k) => k.startsWith(text))) starts.push(item);
    else if (list.some((k) => k.includes(text))) contains.push(item);
  }
  return [...starts, ...contains];
}
