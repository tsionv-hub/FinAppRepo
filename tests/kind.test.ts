import { describe, expect, it } from 'vitest';
import { kindsOf, parseHoldings, trackKind } from '../src/model';

// Made-up track names in the official naming style.
describe('investment type from the track', () => {
  it('reads the official track name', () => {
    expect(trackKind('קרן דוגמה מסלול מניות סחיר', 97)).toEqual({ kind: 'stocks' });
    expect(trackKind('קרן דוגמה מסלול כללי', 40)).toEqual({ kind: 'general' });
    expect(trackKind('קרן דוגמה אג"ח עד 25% מניות', 20)).toEqual({ kind: 'bonds' });
    expect(trackKind('קרן דוגמה - עוקב מדד S&P 500', 100)).toEqual({ kind: 'sp500' });
    expect(trackKind('קרן דוגמה עוקב מדדי מניות', 99)).toEqual({ kind: 'index' });
    expect(trackKind('פנסיה דוגמה - מסלול לבני 50 ומטה', 60)).toEqual({ kind: 'age', age: '≤50' });
    expect(trackKind('פנסיה דוגמה - מסלול לבני 50 עד 60', 40)).toEqual({ kind: 'age', age: '50–60' });
    expect(trackKind('פנסיה דוגמה - מסלול לבני 60 ומעלה', 20)).toEqual({ kind: 'age', age: '60+' });
    expect(trackKind('קרן דוגמה הלכה', 50)).toEqual({ kind: 'halacha' });
  });
  it('falls back on the stock share, then the holding type', () => {
    expect(trackKind('פוליסה דוגמה מנוהל חיצונית', 92)).toEqual({ kind: 'stocks' });
    expect(trackKind('פוליסה דוגמה', 45)).toEqual({ kind: 'general' });
    const H = parseHoldings([
      ['id', 'name', 'type', 'currency', 'current_amount'],
      ['H1', 'ETF', 'Brokerage', 'ILS', 1000], ['H2', 'Bank', 'Cash', 'ILS', 1000], ['H3', 'Grant', 'Stocks', 'ILS', 1000],
    ], { ILS: 1 });
    expect(H.slice(0, 3).map((h) => kindsOf(h)[0].kind)).toEqual(['etf', 'cash', 'single']);
  });
  it('two tracks of different kinds: both, once each', () => {
    const o = (name: string, stocksPct: number) => ({ db: 'pensia', id: 1, name, period: 202610, avg5: null, avg3: null, ytd: null, fee: null, assetsM: 1, stocksPct, foreignPct: null }) as const;
    const fund = { name: 'P', owner: '', balance: 1, monthlyDeposit: 0, depositFeePct: 0, accumulationFeePct: 0, returnPct: 8, coefficient: 200, stopsAtEarlyRetirement: true,
      official: [{ id: 1, w: 0.6, o: o('מסלול מניות', 70) }, { id: 2, w: 0.4, o: o('מסלול לבני 50 ומטה', 60) }, { id: 3, w: 0, o: o('מסלול מניות', 99) }] };
    expect(kindsOf(fund)).toEqual([{ kind: 'stocks' }, { kind: 'age', age: '≤50' }]);
  });
});
