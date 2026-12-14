import { ActionRowBuilder, ButtonBuilder, ButtonStyle } from 'discord.js';
import { limits } from './config.js';
import {
  isQuoteThemeName,
  nextQuoteTheme,
  type QuoteThemeName,
  quoteThemes,
  randomQuoteTheme,
} from './quote-themes.js';

/** The restyle buttons under a quote: the next theme in order, or a random other one. */
export type RestyleAction = 'next' | 'random';

/** Everything a restyle button needs, carried in its custom ID. */
export interface RestyleButton {
  action: RestyleAction;
  /** the theme the quote has now */
  theme: QuoteThemeName;
  /** how many messages of the reply chain were asked for, 1 for none */
  chain: number;
  channelId: string;
  messageId: string;
  /** who made the quote: the only one who may restyle it */
  userId: string;
}

const prefix = 'qr';
const actionCodes: Record<RestyleAction, string> = { next: 'n', random: 'r' };
const snowflake = /^\d{17,20}$/;
const chainDigit = /^[1-9]$/;

/** `qr:<n|r>:<theme>:<chain>:<channel>:<message>:<user>`, at most 81 characters. */
export function encodeRestyleButton(button: RestyleButton): string {
  return [
    prefix,
    actionCodes[button.action],
    button.theme,
    button.chain,
    button.channelId,
    button.messageId,
    button.userId,
  ].join(':');
}

/**
 * The state of a restyle button's custom ID; `null` for anything else. Never throws. It comes
 * back from the client, so the message it names is checked again (read permissions, who wrote it)
 * before it is used, and the presser is compared with `userId`.
 */
export function decodeRestyleButton(customId: string): RestyleButton | null {
  const parts = customId.split(':');
  if (parts.length !== 7 || parts[0] !== prefix) return null;
  const [, code, theme, chain, channelId, messageId, userId] = parts as [
    string,
    string,
    string,
    string,
    string,
    string,
    string,
  ];
  const action = code === 'n' ? 'next' : code === 'r' ? 'random' : null;
  if (action === null || !isQuoteThemeName(theme) || !chainDigit.test(chain)) return null;
  const depth = Number(chain);
  if (depth > limits.quoteChainMessages) return null;
  if (![channelId, messageId, userId].every((id) => snowflake.test(id))) return null;
  return { action, theme, chain: depth, channelId, messageId, userId };
}

/** The theme a pressed button switches to. `random` returns a number in [0, 1). */
export function restyledTheme(
  button: Pick<RestyleButton, 'action' | 'theme'>,
  random: () => number = Math.random,
): QuoteThemeName {
  return button.action === 'next'
    ? nextQuoteTheme(button.theme)
    : randomQuoteTheme(button.theme, random);
}

/** When each person last restyled, oldest first (a restyle moves its person to the end). */
const lastRestyle = new Map<string, number>();
/** The most people tracked at once; past it the oldest entry goes, cooled down or not. */
const restyleTracked = 5000;

/**
 * Whether `userId` may restyle now (at most once per `limits.quoteRestyleCooldownMs`, on top of
 * the job queue's one image per person), and if so records it. Entries past their cooldown are
 * dropped from the front as it goes, so the map holds only people inside it (and at most
 * `restyleTracked`). In memory, lost on restart.
 */
export function takeRestyleSlot(userId: string, now = Date.now()): boolean {
  for (const [user, at] of lastRestyle) {
    if (now - at < limits.quoteRestyleCooldownMs) break;
    lastRestyle.delete(user);
  }
  const last = lastRestyle.get(userId);
  if (last !== undefined && now - last < limits.quoteRestyleCooldownMs) return false;
  lastRestyle.delete(userId);
  if (lastRestyle.size >= restyleTracked) {
    const oldest = lastRestyle.keys().next();
    if (!oldest.done) lastRestyle.delete(oldest.value);
  }
  lastRestyle.set(userId, now);
  return true;
}

/** How many people `takeRestyleSlot` is tracking (for tests). */
export function trackedRestylers(): number {
  return lastRestyle.size;
}

/** The row of restyle buttons under a quote in `state.theme`. */
export function restyleRow(state: Omit<RestyleButton, 'action'>) {
  const next = nextQuoteTheme(state.theme);
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(encodeRestyleButton({ ...state, action: 'next' }))
      .setStyle(ButtonStyle.Secondary)
      .setEmoji('🎨')
      .setLabel(`Next: ${quoteThemes[next].label}`),
    new ButtonBuilder()
      .setCustomId(encodeRestyleButton({ ...state, action: 'random' }))
      .setStyle(ButtonStyle.Secondary)
      .setEmoji('🎲')
      .setLabel('Surprise me'),
  );
}
