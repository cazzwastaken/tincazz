import type { Offer } from './offer.js';

export const shopPages = ['home', 'freeze'] as const;
export type ShopPage = (typeof shopPages)[number];

/**
 * The shop card's controls. All carry the card's owner, the only one who may use them:
 *
 * - `sh:page:<userId>:<page>` opens a page.
 * - `sh:buy:<userId>:<item>:<price>:<token>` buys what the card offered (`Offer`).
 */
export type ShopId =
  | { kind: 'page'; userId: string; page: ShopPage }
  | ({ kind: 'buy'; userId: string; item: string } & Offer);

export function encodeShopId(id: ShopId): string {
  switch (id.kind) {
    case 'page':
      return `sh:page:${id.userId}:${id.page}`;
    case 'buy':
      return `sh:buy:${id.userId}:${id.item}:${id.price}:${id.token}`;
  }
}

const user = '(\\d{1,20})';
const item = '([a-z][a-z0-9-]{0,23})';
const pagePattern = new RegExp(`^sh:page:${user}:([a-z]+)$`);
const buyPattern = new RegExp(`^sh:buy:${user}:${item}:([1-9]\\d{0,7}):([a-z0-9.]{1,36})$`);

/** Undefined for anything this feature did not encode, so other handlers' IDs are ignored. */
export function decodeShopId(customId: string): ShopId | undefined {
  const page = pagePattern.exec(customId);
  if (page) {
    const name = shopPages.find((value) => value === page[2]);
    return name && { kind: 'page', userId: page[1] as string, page: name };
  }
  const buy = buyPattern.exec(customId);
  if (buy) {
    return {
      kind: 'buy',
      userId: buy[1] as string,
      item: buy[2] as string,
      price: Number(buy[3]),
      token: buy[4] as string,
    };
  }
  return undefined;
}
