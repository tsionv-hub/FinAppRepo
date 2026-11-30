// Fees vs return (SPEC v1.34): is a pricier option worth it for a better return?
// Pure: the panel in src/ui/feecheck.ts draws what these work out.

export interface FeeSide {
  /** Yearly return before fees, %. */
  ret: number;
  /** Yearly fee, %. */
  fee: number;
}

export interface FeeCompare {
  years: number;
  /** Value at the start of each year, 0..years (A and B). */
  a: number[];
  b: number[];
  /** Net yearly returns, %. */
  netA: number;
  netB: number;
  /** B's extra fee and extra return before fees, percentage points. */
  extraFee: number;
  extraRet: number;
  /** The return before fees B needs just to match A, %. */
  breakEven: number;
  /** B's end value minus A's. */
  diff: number;
}

/** Value at the end of each year: monthly compounding at the net yearly rate, deposits at each month's end. */
export function growth(amount: number, monthly: number, years: number, netPct: number): number[] {
  const g = Math.pow(1 + netPct / 100, 1 / 12);
  const out = [amount];
  let v = amount;
  for (let m = 1; m <= years * 12; m++) {
    v = v * g + monthly;
    if (m % 12 === 0) out.push(v);
  }
  return out;
}

/**
 * A against B on the same money. The fee comes straight off the return, so B matches A when it
 * earns exactly its extra fee more before fees; the years and amount only set how much the gap is worth.
 */
export function compareFees(amount: number, monthly: number, years: number, A: FeeSide, B: FeeSide): FeeCompare {
  const netA = A.ret - A.fee;
  const netB = B.ret - B.fee;
  const a = growth(amount, monthly, years, netA);
  const b = growth(amount, monthly, years, netB);
  return {
    years, a, b, netA, netB,
    extraFee: B.fee - A.fee,
    extraRet: B.ret - A.ret,
    breakEven: A.ret + (B.fee - A.fee),
    diff: b[years] - a[years],
  };
}

/** How much less you'd end with after each horizon, paying `extra` % a year more for the same return. */
export function extraFeeCost(amount: number, monthly: number, netPct: number, extras: number[], horizons: number[]): number[][] {
  return extras.map((x) => horizons.map((y) => growth(amount, monthly, y, netPct)[y] - growth(amount, monthly, y, netPct - x)[y]));
}

/**
 * Total fees paid over the years, in shekels: each month the fee's share of that month's growth
 * (gross growth minus net growth on the balance), the same monthly model as `growth`.
 */
export function feesPaid(amount: number, monthly: number, years: number, ret: number, fee: number): number {
  const gross = Math.pow(1 + ret / 100, 1 / 12);
  const net = Math.pow(1 + (ret - fee) / 100, 1 / 12);
  let v = amount;
  let paid = 0;
  for (let m = 1; m <= years * 12; m++) {
    paid += v * (gross - net);
    v = v * net + monthly;
  }
  return paid;
}
