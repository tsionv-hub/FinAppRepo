import { describe, expect, it } from 'vitest';
import { peersFrom, standing } from '../src/official/peers';
import { parseHoldings, placeMoney } from '../src/model';

// Made-up tracks in the official record format.
const rec = (id: number, name: string, cls: string, avg5: number | null, avg3: number | null, fee: number, assets = 500, stocks = 98) => ({
  FUND_ID: id, FUND_NAME: name, FUND_CLASSIFICATION: cls, REPORT_PERIOD: 202610, AVG_ANNUAL_YIELD_TRAILING_5YRS: avg5,
  AVG_ANNUAL_YIELD_TRAILING_3YRS: avg3, AVG_ANNUAL_MANAGEMENT_FEE: fee, TOTAL_ASSETS: assets, STOCK_MARKET_EXPOSURE: (assets * stocks) / 100,
});
const STUDY = 'קרנות השתלמות', INV = 'קופת גמל להשקעה';
const peers = peersFrom('gemel', [
  rec(1, 'קרן א מסלול מניות', STUDY, 12, 18, 0.5),
  rec(2, 'קרן ב מסלול מניות', STUDY, 11, 17, 0.7),
  rec(3, 'קרן ג מסלול מניות', STUDY, 10, 16, 0.4),
  rec(4, 'קרן ד מסלול מניות', STUDY, 9, 15, 0.6),
  rec(5, 'קרן ה מסלול מניות קטנה', STUDY, 20, 25, 0.3, 5),
  rec(6, 'קרן ו מסלול מניות', INV, 30, 30, 0.3),
  rec(7, 'קרן ז מסלול כללי', STUDY, 25, 20, 0.3, 500, 50),
  rec(8, 'קרן ח מסלול מניות חדש', STUDY, null, 19, 0.5),
]);
const P = (id: number) => peers.find((p) => p.id === id)!;

describe('better track finder', () => {
  it('ranks among the same kind of track in the same kind of fund, leaving out small ones', () => {
    const s = standing(P(3), peers)!;
    // Peers: 1, 2, 3, 4 (5 is too small, 6 is another kind of fund, 7 another track kind, 8 has no 5-year figure).
    expect([s.by, s.rank, s.of, s.best, s.worst, s.median]).toEqual(['avg5', 3, 4, 12, 9, 10.5]);
    expect(s.pctile).toBeCloseTo(1 / 3, 9);
    expect(s.top.map((p) => p.id)).toEqual([1, 2, 4]);
    expect(s.feeMedian).toBeCloseTo(0.55, 9);
  });
  it('a track with no 5-year history is ranked by the 3-year figure', () => {
    const s = standing(P(8), peers)!;
    expect([s.by, s.rank, s.of]).toEqual(['avg3', 1, 5]);
  });
  it('too few peers: no standing', () => {
    expect(standing(P(6), peers)).toBeNull();
  });
});

describe('where to put new money', () => {
  const H = parseHoldings([
    ['id', 'name', 'type', 'currency', 'current_amount', 'return_5y_avg_pct', 'management_fee_pct', 'deposit_fee_pct', 'tax_type'],
    ['H1', 'Study', 'Study fund', 'ILS', 1000, 8, 0.5, 0, 'none'],
    ['H2', 'Invest', 'Investment fund', 'ILS', 1000, 8, 0.5, 0, 'capital_gain'],
    ['H3', 'Policy', 'Savings plan', 'ILS', 1000, 8, 0.5, 2, 'capital_gain'],
    ['H4', 'Bank', 'Cash', 'ILS', 1000, 0, 0, 0, 'none'],
  ], { ILS: 1 });
  const r = placeMoney(H, { amount: 10000, monthly: false, years: 10, factor: 1, cgTax: 0.25, incomeTax: 0.47 });
  it('same return: the tax-free one wins, and a deposit fee costs', () => {
    expect(r.map((x) => x.h.name)).toEqual(['Study', 'Invest', 'Policy']);
    expect(r[0].gross).toBeCloseTo(10000 * Math.pow(1.075, 10), 4);
    expect(r[0].tax).toBe(0);
    expect(r[1].tax).toBeCloseTo((r[1].gross - 10000) * 0.25, 6);
    expect(r[2].gross).toBeCloseTo(r[1].gross * 0.98, 4);
  });
  it('monthly: paid in is amount × 12 × years', () => {
    const m = placeMoney(H, { amount: 1000, monthly: true, years: 5, factor: 1, cgTax: 0.25, incomeTax: 0.47 });
    expect(m[0].paidIn).toBe(60000);
    expect(m[0].gross).toBeGreaterThan(60000);
  });
});
