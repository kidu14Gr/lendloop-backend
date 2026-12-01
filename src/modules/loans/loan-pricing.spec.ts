import { billableUnits, quoteLoan } from './loan-pricing.js';

const at = (iso: string) => new Date(iso);

describe('loan pricing', () => {
  it('charges whole periods with a 15-minute grace, at least one', () => {
    const start = at('2026-06-01T08:00:00Z');
    expect(billableUnits(start, at('2026-06-01T09:00:00Z'), 'DAY')).toBe(1);
    expect(billableUnits(start, at('2026-06-02T08:10:00Z'), 'DAY')).toBe(1);
    expect(billableUnits(start, at('2026-06-02T08:30:00Z'), 'DAY')).toBe(2);
    expect(billableUnits(start, at('2026-06-01T11:00:00Z'), 'HOUR')).toBe(3);
    expect(billableUnits(start, at('2026-06-09T08:00:00Z'), 'WEEK')).toBe(2);
  });

  it('multiplies price × periods × quantity, deposit × quantity', () => {
    expect(
      quoteLoan({
        pricingType: 'PAID',
        priceMinor: 30000,
        pricingPeriod: 'DAY',
        depositMinor: 100000,
        quantity: 2,
        startsAt: at('2026-06-01T08:00:00Z'),
        endsAt: at('2026-06-04T08:00:00Z'),
      }),
    ).toEqual({ units: 3, totalMinor: 180000, depositMinor: 200000 });
  });

  it('free loans cost nothing but may carry a deposit', () => {
    expect(
      quoteLoan({
        pricingType: 'FREE',
        priceMinor: null,
        pricingPeriod: null,
        depositMinor: 50000,
        quantity: 1,
        startsAt: at('2026-06-01T08:00:00Z'),
        endsAt: at('2026-06-02T08:00:00Z'),
      }),
    ).toEqual({ units: null, totalMinor: 0, depositMinor: 50000 });
  });
});
