import { describe, expect, it } from 'vitest';
import { detailCell, fingerprint, historyRow, parseHistory, pastPoints, sameDay, shouldLog, stamp, type Snapshot } from '../src/sheets/history';

// Made-up tabs.
const H = [
  ['id', 'name', 'type', 'currency', 'current_amount', 'deposited_amount', 'ticker', 'quantity', 'last_updated'],
  ['H1', 'Fund', 'Investment fund', 'ILS', 1000, 900, '', '', '2026-10-31'],
  ['H2', 'ETF', 'Brokerage', 'USD', 500, 400, 'NYSE:XYZ', 10, ''],
];
const tabs = (h = H, deposits = [['holding_id', 'date', 'amount'], ['H1', '2026-01-01', 900]]) => ({ holdings: h, pension: [], deposits, grants: [], goals: [['id', 'name', 'target_amount_ILS', 'target_year', 'type'], ['G1', 'Car', 100000, 2030, 'goal']], loans: [] });

describe('history: what counts as a change', () => {
  const base = fingerprint(tabs());
  it('a live-priced amount moving is not a change', () => {
    const h = H.map((r) => [...r]);
    h[2][4] = 777;
    expect(fingerprint(tabs(h))).toBe(base);
  });
  it('a hand-entered amount, a deposit or a goal is a change', () => {
    const h = H.map((r) => [...r]);
    h[1][4] = 1100;
    expect(fingerprint(tabs(h))).not.toBe(base);
    expect(fingerprint(tabs(H, [['holding_id', 'date', 'amount'], ['H1', '2026-01-01', 900], ['H1', '2026-11-30', 100]]))).not.toBe(base);
    const g = tabs();
    g.goals[1][2] = 120000;
    expect(fingerprint(g)).not.toBe(base);
  });
  it('the quantity of a live holding is a change (you bought or sold)', () => {
    const h = H.map((r) => [...r]);
    h[2][7] = 12;
    expect(fingerprint(tabs(h))).not.toBe(base);
  });
});

describe('history: when to log', () => {
  const last = { row: 2, date: new Date(2026, 10, 20, 9, 0), preTax: 1, postTax: 1, fingerprint: 'abc' };
  it('first line, interval, change, or nothing', () => {
    expect(shouldLog(undefined, new Date(2026, 10, 30), 7, 'abc')).toBe('first');
    expect(shouldLog(last, new Date(2026, 10, 25), 7, 'abc')).toBeNull();
    expect(shouldLog(last, new Date(2026, 10, 27, 9, 0), 7, 'abc')).toBe('interval');
    expect(shouldLog(last, new Date(2026, 10, 21), 7, 'xyz')).toBe('change');
    expect(shouldLog(last, new Date(2026, 11, 30), 0, 'xyz')).toBeNull();
  });
  it('one line a day: a change later the same day replaces it', () => {
    expect(sameDay(new Date(2026, 10, 20, 23, 59), last.date)).toBe(true);
    expect(sameDay(new Date(2026, 10, 21, 0, 1), last.date)).toBe(false);
  });
});

describe('history: rows', () => {
  const snap: Snapshot = {
    date: new Date(2026, 10, 30, 14, 5), reason: 'first', preTax: 1000.4, postTax: 900.6, liquidPostTax: 800, pension: 5000, free: 100,
    retirementYear: 2040, atRetirement: 123456.7, fingerprint: 'abc12345', version: '9.9.9',
    detail: [{ id: 'H1', name: 'Fund', type: 'Investment fund', value: 1000, deposited: 900, amount: 1000, currency: 'ILS', rate: 1, ret: 7.123, src: 'official' }],
  };
  it('a History line and its detail lines; read back', () => {
    expect(stamp(snap.date)).toBe('2026-11-30 14:05');
    const row = historyRow(snap);
    expect(row).toEqual(['2026-11-30 14:05', 'first', 1000, 901, 800, 5000, 100, 2040, 123457, 'abc12345', '9.9.9', detailCell(snap)]);
    expect(JSON.parse(detailCell(snap))).toEqual({ H1: [1000, 900, 1000, 'ILS', 1, 7.12, 'official'] });
    const back = parseHistory([['date', 'reason', 'total_pre_tax_ILS', 'total_post_tax_ILS', 'liquid_post_tax_ILS', 'pension_ILS', 'free_money_ILS', 'retirement_year', 'projected_post_tax_at_retirement_ILS', 'fingerprint'], row, ['junk']]);
    expect(back).toEqual([{ row: 2, date: snap.date, preTax: 1000, postTax: 901, fingerprint: 'abc12345' }]);
  });
  it('past points: months before now, today’s money with inflation; today’s own line is not drawn', () => {
    const now = new Date(2026, 10, 30);
    const h = parseHistory([['date', 'total_pre_tax_ILS', 'total_post_tax_ILS'], ['2025-11-30 10:00', 1000, 800], ['2026-11-30 09:00', 2000, 1500]]);
    const p = pastPoints(h, now, 0.03);
    expect(p).toHaveLength(1);
    expect(p[0][0]).toBeCloseTo(-12, 0);
    expect(p[0][1]).toBeCloseTo(1030, 0);
  });
});
