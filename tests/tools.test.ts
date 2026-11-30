import { describe, expect, it } from 'vitest';
import { parseHoldings, parsePension } from '../src/model';
import { feeRows } from '../src/ui/tools';

// Made-up holdings and fees.
describe('fees per holding', () => {
  const H = parseHoldings([
    ['id', 'name', 'type', 'currency', 'current_amount', 'management_fee_pct', 'deposit_fee_pct', 'expected_yearly_cost'],
    ['H1', 'Fund A', 'Investment fund', 'ILS', 100000, 0.5, '', '(0.6,50%),(0.8,50%)'],
    ['H2', 'Study B', 'Study fund', 'ILS', 200000, 0.2, 0, '?'],
    ['H3', 'Bank', 'Cash', 'ILS', 50000, 0, '', ''],
    ['H4', 'Grant', 'Stocks', 'USD', 1000, 0, '', ''],
  ], { ILS: 1, USD: 3.7 });
  const P = parsePension([['name', 'current_amount_ILS', 'monthly_deposit_ILS', 'deposit_fee_pct', 'accumulation_fee_pct'], ['Pen', 300000, 1000, 2, 0.1]]);
  const rows = feeRows(H, P);
  it('leaves out cash and stock grants, and sorts by shekels a year', () => {
    expect(rows.map((r) => r.name)).toEqual(['Pen', 'Fund A', 'Study B']);
  });
  it('shekels a year: balance × fee, plus a year of deposits for pension; expected cost weighted', () => {
    expect(rows[0].ils).toBeCloseTo(300 + 240, 6);
    expect(rows[1]).toMatchObject({ ils: 500, cost: 0.7, dep: null });
    expect(rows[2]).toMatchObject({ ils: 400, cost: null, dep: 0 });
  });
});
