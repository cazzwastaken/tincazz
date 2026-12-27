import { EconomyError, InsufficientFundsError } from '../economy/index.js';
import { coins } from '../ui/index.js';

const texts = {
  owned: 'You already have this.',
  changed: 'This changed since the card was shown. Check it again below.',
  gone: 'This is no longer for sale.',
  tooFar: 'You have this role for a long time already. Renew it later.',
  notOwned: "You don't have this yet.",
} as const;

export type ShopRefusal = keyof typeof texts;

/** An expected refusal: nothing was charged. */
export class ShopError extends EconomyError {
  public readonly refusal: ShopRefusal;

  public constructor(refusal: ShopRefusal) {
    super(`Shop refused: ${refusal}`);
    this.refusal = refusal;
  }
}

/** What a refused press tells the buyer, or undefined for an unexpected error. */
export function shopErrorText(error: unknown): string | undefined {
  if (error instanceof ShopError) return `${texts[error.refusal]} Nothing was charged.`;
  if (error instanceof InsufficientFundsError) {
    return `You need ${coins(error.needed)} coins and have ${coins(error.balance)}. Nothing was charged.`;
  }
  return undefined;
}
