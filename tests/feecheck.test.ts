import { describe, expect, it } from 'vitest';
import { compareFees, extraFeeCost, growth } from '../src/model/feecheck';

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
});
