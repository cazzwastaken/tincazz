import type { Offer } from './offer.js';

/**
 * The shop card's controls. All carry the card's owner, the only one who may use them. A view is
 * a page or an item; the card falls back to the home page for one that no longer exists.
 *
 * - `sh:open:<userId>:<view>` opens a view.
 * - `sh:pick:<userId>` is the select menu of a page; its value is the view to open.
 * - `sh:buy:<userId>:<item>:<price>:<token>` buys what the card offered (`Offer`).
 * - `sh:on:<userId>:<item>` and `sh:off:<userId>:<item>` wear a cosmetic or take it off.
 */
export type ShopId =
  | { kind: 'pick'; userId: string }
  | { kind: 'open' | 'on' | 'off'; userId: string; view: string }
  | ({ kind: 'buy'; userId: string; view: string } & Offer);

export function encodeShopId(id: ShopId): string {
  const start = `sh:${id.kind}:${id.userId}`;
  if (id.kind === 'pick') return start;
  if (id.kind === 'buy') return `${start}:${id.view}:${id.price}:${id.token}`;
  return `${start}:${id.view}`;
}

const view = '[a-z][a-z0-9-]{0,23}';
const viewPattern = new RegExp(`^${view}$`);
const pattern = new RegExp(
  `^sh:(?:(pick):(\\d{1,20})|(open|on|off):(\\d{1,20}):(${view})|buy:(\\d{1,20}):(${view}):([1-9]\\d{0,7}):([a-z0-9.]{1,36}))$`,
);

/** Undefined for anything this feature did not encode, so other handlers' IDs are ignored. */
export function decodeShopId(customId: string): ShopId | undefined {
  const match = pattern.exec(customId);
  if (!match) return undefined;
  const [, pick, pickUser, plain, plainUser, plainView, buyUser, buyView, price, token] = match;
  if (pick) return { kind: 'pick', userId: pickUser as string };
  if (plain) {
    return {
      kind: plain as 'open' | 'on' | 'off',
      userId: plainUser as string,
      view: plainView as string,
    };
  }
  return {
    kind: 'buy',
    userId: buyUser as string,
    view: buyView as string,
    price: Number(price),
    token: token as string,
  };
}

/** Whether a select menu's value can name a view. */
export const isShopView = (value: string): boolean => viewPattern.test(value);
