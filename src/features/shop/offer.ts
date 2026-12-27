/**
 * What a card offered: its price and a token for the state it was made from. The purchase works
 * both out again inside its transaction and refuses when either differs, so a second press, an old
 * card or another device never charges for something the buyer was not shown.
 */
export interface Offer {
  price: number;
  /** Lower case letters, digits and dots: it travels in a custom ID (`custom-ids.ts`). */
  token: string;
}

export const sameOffer = (a: Offer, b: Offer): boolean =>
  a.price === b.price && a.token === b.token;

export interface Buyer {
  guildId: string;
  userId: string;
}
