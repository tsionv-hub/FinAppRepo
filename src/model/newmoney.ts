// Where to put new money (SPEC v1.41): one amount (once, or every month) put into each of your
// holdings for the same number of years: what it grows to, and what is left after the deposit fee and
// the tax when you take it out. Pure.

import { growth } from './feecheck';
import { netReturn } from './engine';
import type { Holding, TaxType } from './types';

export interface PlaceInput {
  /** Once now (`monthly` false) or every month. */
  amount: number;
  monthly: boolean;
  years: number;
  /** Scenario share of the return (Params.returnFactor). */
  factor: number;
  /** Capital gains and income tax rates, fractions. */
  cgTax: number;
  incomeTax: number;
}

export interface Placement {
  h: Holding;
  /** Yearly return it grows at, % (best 5-year return × scenario − your fee, as in the projection). */
  net: number;
  depositFeePct: number;
  /** Money put in, before the deposit fee. */
  paidIn: number;
  /** Value at the end, before tax. */
  gross: number;
  tax: number;
  /** What you'd take home: gross − tax. */
  afterTax: number;
  taxType: TaxType;
}

/**
 * Holdings new money can go into: investment funds, savings plans and brokerage with a value. Not study funds
 * (the owner already deposits the yearly maximum), cash, stock grants or pension.
 */
export const PLACE_TYPES = ['Investment fund', 'Savings plan', 'Brokerage'];

export function placeMoney(H: Holding[], x: PlaceInput): Placement[] {
  const years = Math.max(1, Math.round(x.years));
  return H.filter((h) => !h.synthetic && PLACE_TYPES.includes(h.type) && h.value > 0)
    .map((h) => {
      const net = netReturn(h, x.factor);
      const df = Math.max(0, h.info?.depositFeePct ?? 0) / 100;
      const inEach = x.amount * (1 - df);
      const paidIn = x.monthly ? x.amount * 12 * years : x.amount;
      const gross = x.monthly ? growth(0, inEach, years, net)[years] : growth(inEach, 0, years, net)[years];
      // Tax on the gain over what you paid in; a study fund (tax "none") pays none.
      const gain = Math.max(0, gross - paidIn);
      const tax = h.tax === 'capital_gain' ? gain * x.cgTax : h.tax === 'income' ? gain * x.incomeTax : 0;
      return { h, net, depositFeePct: df * 100, paidIn, gross, tax, afterTax: gross - tax, taxType: h.tax };
    })
    .sort((a, b) => b.afterTax - a.afterTax);
}
