import type {
  PricingPeriod,
  PricingType,
} from '../../generated/prisma/client.js';

/** How a price is returned by the API. Money is always integer minor units. */
export type PricingView =
  | { type: 'FREE' }
  | {
      type: 'PAID';
      /** Smallest currency unit: 15000 = 150.00 ETB. */
      amountMinor: number;
      currency: string;
      period: PricingPeriod;
    };

export function toPricingView(row: {
  pricingType: PricingType;
  priceMinor: number | null;
  currency: string | null;
  pricingPeriod: PricingPeriod | null;
}): PricingView {
  if (
    row.pricingType === 'PAID' &&
    row.priceMinor !== null &&
    row.currency &&
    row.pricingPeriod
  ) {
    return {
      type: 'PAID',
      amountMinor: row.priceMinor,
      currency: row.currency,
      period: row.pricingPeriod,
    };
  }
  return { type: 'FREE' };
}
