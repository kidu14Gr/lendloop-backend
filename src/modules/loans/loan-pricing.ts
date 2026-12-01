import type {
  PricingPeriod,
  PricingType,
} from '../../generated/prisma/client.js';

const HOUR_MS = 60 * 60 * 1000;
export const PERIOD_MS: Readonly<Record<PricingPeriod, number>> = {
  HOUR: HOUR_MS,
  DAY: 24 * HOUR_MS,
  WEEK: 7 * 24 * HOUR_MS,
};

/** A few minutes over a period aren't charged as a whole extra period. */
export const GRACE_MS = 15 * 60 * 1000;

/** Largest total we store (Postgres integer). */
export const MAX_TOTAL_MINOR = 2_000_000_000;

/** Number of periods charged for a loan window (at least one). */
export function billableUnits(
  startsAt: Date,
  endsAt: Date,
  period: PricingPeriod,
): number {
  const duration = endsAt.getTime() - startsAt.getTime();
  return Math.max(1, Math.ceil((duration - GRACE_MS) / PERIOD_MS[period]));
}

export interface LoanQuote {
  /** Periods charged; null for free loans. */
  units: number | null;
  totalMinor: number;
  depositMinor: number | null;
}

/**
 * What the borrower will pay: price × periods × quantity (deposit × quantity).
 * Computed from the price snapshot taken at request time, so later listing
 * price changes never affect an existing request.
 */
export function quoteLoan(input: {
  pricingType: PricingType;
  priceMinor: number | null;
  pricingPeriod: PricingPeriod | null;
  depositMinor: number | null;
  quantity: number;
  startsAt: Date;
  endsAt: Date;
}): LoanQuote {
  const deposit =
    input.depositMinor === null ? null : input.depositMinor * input.quantity;
  if (
    input.pricingType !== 'PAID' ||
    input.priceMinor === null ||
    input.pricingPeriod === null
  ) {
    return { units: null, totalMinor: 0, depositMinor: deposit };
  }
  const units = billableUnits(
    input.startsAt,
    input.endsAt,
    input.pricingPeriod,
  );
  return {
    units,
    totalMinor: input.priceMinor * units * input.quantity,
    depositMinor: deposit,
  };
}
