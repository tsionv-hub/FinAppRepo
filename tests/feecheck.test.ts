import { describe, expect, it } from 'vitest';
import { compareFees, extraFeeCost, feesPaid, growth } from '../src/model/feecheck';

describe('fees vs return', () => {
  it('grows by the net return, with monthly deposits', () => {
    expect(growth(100000, 0, 1, 10)[1]).toBeCloseTo(110000, 6);
    expect(growth(0, 100, 1, 0)[1]).toBeCloseTo(1200, 6);
    expect(growth(1000, 0, 3, 5)).toHaveLength(4);
  });

  it('B matches A exactly when it earns its extra fee more before fees', () => {
    const c = compareFees(281671, 0, 20, { ret: 8, fee: 0.22 }, { ret: 8.72, fee: 0.94 });
    expect(c.breakEven).toBeCloseTo(8.72, 9);
    expect(Math.abs(c.diff)).toBeLessThan(0.01);
  });

  it('less edge than the extra fee: B ends behind, and the gap grows with the years', () => {
    const c10 = compareFees(281671, 0, 10, { ret: 8, fee: 0.22 }, { ret: 8.5, fee: 0.94 });
    const c20 = compareFees(281671, 0, 20, { ret: 8, fee: 0.22 }, { ret: 8.5, fee: 0.94 });
    expect(c20.diff).toBeLessThan(c10.diff);
    expect(c20.diff).toBeLessThan(0);
    expect(c20.extraFee).toBeCloseTo(0.72, 9);
  });

  it('the cost of an extra fee at equal returns', () => {
    const [[c10, c20]] = extraFeeCost(100000, 0, 7, [0.5], [10, 20]);
    expect(c10).toBeGreaterThan(0);
    expect(c20).toBeGreaterThan(c10 * 2);
  });

  it('fees paid: none at 0%, more with a higher fee and more years, and they account for the gap', () => {
    expect(feesPaid(100000, 0, 10, 7, 0)).toBe(0);
    const f1 = feesPaid(100000, 0, 10, 7, 0.5);
    expect(feesPaid(100000, 0, 10, 7, 1)).toBeGreaterThan(f1);
    expect(feesPaid(100000, 0, 20, 7, 0.5)).toBeGreaterThan(f1);
    // Fees paid are at least the end-value gap they cause minus the growth they'd have earned (so less than the gap).
    const gap = growth(100000, 0, 10, 7)[10] - growth(100000, 0, 10, 6.5)[10];
    expect(f1).toBeLessThan(gap);
    expect(f1).toBeGreaterThan(gap * 0.7);
  });
});
