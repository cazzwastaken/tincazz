/**
 * `text` as Discord's markdown escape leaves it for the other rules: every escaped character (a
 * backslash before anything but a letter, digit or space) becomes `·`. A mention, link or
 * formatting token still found in the result would render as markup.
 */
export function liveMarkup(text: string): string {
  return text.replace(/\\([^0-9A-Za-z\s])/gu, '·');
}
