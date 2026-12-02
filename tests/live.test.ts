import { describe, expect, it } from 'vitest';
import { quotes } from '../src/sheets/live';

// Made-up rows.
const H = [
  ['id', 'type', 'currency', 'current_amount', 'ticker', 'quantity'],
  ['H1', 'Cash', 'USD', 1000, '', ''],
  ['H2', 'Stocks (unvested)', 'USD', 9000, 'NASDAQ:XYZ', 300],
  ['H3', 'Stocks', 'USD', 4000, 'NASDAQ:XYZ', 100],
];
describe('live quotes', () => {
  it('USD/ILS from Settings and the stock price from the vested holding (amount ÷ quantity), with the day’s change', () => {
    const q = quotes([['USD', 3.5], ['usd_prev_close', 3.4], ['stock_change_pct', -1.25]], H);
    expect(q[0]).toMatchObject({ label: 'USD/ILS', value: 3.5, currency: 'ILS' });
    expect(q[0].changePct).toBeCloseTo((0.1 / 3.4) * 100, 9);
    expect(q[1]).toEqual({ label: 'XYZ', value: 40, currency: 'USD', changePct: -1.25 });
  });
  it('no change keys: no change; no stock: just the rate', () => {
    expect(quotes([['USD', 3.5]], H).map((x) => x.changePct)).toEqual([null, null]);
    expect(quotes([['USD', 3.5]], [H[0], H[1]]).map((x) => x.label)).toEqual(['USD/ILS']);
  });
});
