/** The lowest price of anything sold: above what one bailout pays (375), so it can't buy an item. */
export const minPrice = 500;

/**
 * Saves the daily streak over one missed UTC day; a member holds at most one. Saving a capped
 * streak is worth 1,575 daily coins over the six days a new one takes to grow back, and 550 more
 * for someone who takes a bailout on each of those days, so the price stays above 2,125
 * (`test/shop-freeze.test.ts` works it out from the economy config).
 */
export const streakFreeze = { price: 2_500 } as const;
