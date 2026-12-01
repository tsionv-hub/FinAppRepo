// History log (SPEC v1.42, v1.43): the app keeps a diary of your money in the sheet.
// On each load it writes one line to the History tab (totals, and each holding in a compact `detail` cell),
// but only when the last line is at least `history_interval_days` old (default 7), or when something you
// change by hand differs from the last line (amounts, deposits, fees, tracks, goals, loans). At most one line
// a day: a later change on the same day replaces that day's line. Live-priced rows (a ticker or a quantity)
// are left out of the change check, as they move every day. Pure, apart from writeHistory.

import type { Cell, Rows } from '../model/parse';
import { a1, SheetsClient } from './api';

export const HISTORY_TAB = 'History';
export const HISTORY_COLS = ['date', 'reason', 'total_pre_tax_ILS', 'total_post_tax_ILS', 'liquid_post_tax_ILS', 'pension_ILS', 'free_money_ILS', 'retirement_year', 'projected_post_tax_at_retirement_ILS', 'fingerprint', 'app_version', 'detail'] as const;

export type LogReason = 'first' | 'interval' | 'change';

/** One History line as read back: its date and the totals. */
export interface HistoryPoint {
  /** Sheet row (1-based), to replace the day's line. */
  row: number;
  date: Date;
  preTax: number;
  postTax: number;
  fingerprint: string;
}

const s = (v: Cell) => String(v ?? '').trim();

/** FNV-1a, 32 bits, as 8 hex digits: a short stamp of the hand-entered data, not a security hash. */
export function hash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/** The columns of a tab by name, row by row (header row skipped). */
function pick(rows: Rows, cols: string[]): string[] {
  const head = (rows[0] ?? []).map(s);
  const idx = cols.map((c) => head.indexOf(c));
  return rows.slice(1).filter((r) => r.some((v) => s(v) !== '')).map((r) => idx.map((i) => (i < 0 ? '' : s(r[i]))).join('|'));
}

/**
 * A stamp of everything you change by hand. A different stamp than the last History line means something changed.
 * Holdings with a ticker or a quantity are priced live, so their amount is left out (it moves every day).
 */
export function fingerprint(t: { holdings: Rows; pension: Rows; deposits: Rows; grants: Rows; goals: Rows; loans: Rows }): string {
  const head = (t.holdings[0] ?? []).map(s);
  const live = (r: Cell[]) => ['ticker', 'quantity'].some((c) => head.indexOf(c) >= 0 && s(r[head.indexOf(c)]) !== '');
  const amt = head.indexOf('current_amount');
  const holdings = [t.holdings[0] ?? [], ...t.holdings.slice(1).map((r) => (amt >= 0 && live(r) ? r.map((v, i) => (i === amt ? '' : v)) : r))];
  const parts = [
    pick(holdings, ['id', 'type', 'currency', 'current_amount', 'deposited_amount', 'fund_number', 'management_fee_pct', 'deposit_fee_pct', 'return_5y_avg_pct', 'include_in_total', 'last_updated', 'quantity']),
    pick(t.pension, ['name', 'current_amount_ILS', 'monthly_deposit_ILS', 'deposit_fee_pct', 'accumulation_fee_pct', 'yearly_return_pct', 'fund_number']),
    pick(t.deposits, ['holding_id', 'date', 'amount']),
    pick(t.grants, ['holding_id', 'date', 'shares']),
    pick(t.goals, ['id', 'name', 'target_amount_ILS', 'target_year', 'target_month', 'type', 'spend_when_due', 'repeat_every_years', 'repeat_until_year']),
    pick(t.loans, ['name', 'balance_ILS', 'interest_rate_pct', 'monthly_payment_ILS', 'repay_year', 'repay_month']),
  ];
  return hash(parts.map((p) => p.join('\n')).join('\n#\n'));
}

/** Should the app write a line now? First line ever, the interval has passed, or your data changed. Interval 0 = off. */
export function shouldLog(last: HistoryPoint | undefined, now: Date, intervalDays: number, fp: string): LogReason | null {
  if (!(intervalDays > 0)) return null;
  if (!last) return 'first';
  if (fp !== last.fingerprint) return 'change';
  return (now.getTime() - last.date.getTime()) / 86400000 >= intervalDays - 1 / 24 ? 'interval' : null;
}

/** Same calendar day (local time): the new line replaces that day's line instead of adding one. */
export const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

/** "2026-11-30 14:05", local time: sorts as text and reads the same in any sheet locale. */
export function stamp(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function parseStamp(v: Cell): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?/.exec(s(v));
  return m ? new Date(+m[1], +m[2] - 1, +m[3], +(m[4] ?? 0), +(m[5] ?? 0)) : null;
}

/** History rows (header first) → points, oldest first. Rows without a readable date are skipped. */
export function parseHistory(rows: Rows): HistoryPoint[] {
  const head = (rows[0] ?? []).map(s);
  const c = (k: string) => head.indexOf(k);
  const out: HistoryPoint[] = [];
  rows.forEach((r, i) => {
    if (!i) return;
    const date = parseStamp(r[c('date')]);
    if (!date) return;
    out.push({ row: i + 1, date, preTax: Number(r[c('total_pre_tax_ILS')]) || 0, postTax: Number(r[c('total_post_tax_ILS')]) || 0, fingerprint: s(r[c('fingerprint')]) });
  });
  return out.sort((a, b) => a.date.getTime() - b.date.getTime());
}

/**
 * Past points for the projection chart: [k, pre-tax, post-tax], k in months before now (negative).
 * With inflation on, amounts are shown in today's money, like the projection.
 */
export function pastPoints(h: HistoryPoint[], now: Date, inflation: number | null): [number, number, number][] {
  return h
    .map((p): [number, number, number] => {
      const k = (p.date.getTime() - now.getTime()) / (86400000 * 30.4375);
      const f = inflation ? Math.pow(1 + inflation, -k / 12) : 1;
      return [k, p.preTax * f, p.postTax * f];
    })
    .filter((p) => p[0] < -1 / 30);
}

export interface Snapshot {
  date: Date;
  reason: LogReason;
  preTax: number;
  postTax: number;
  liquidPostTax: number;
  pension: number;
  free: number;
  retirementYear: number | null;
  /** Nominal ILS. */
  atRetirement: number | null;
  fingerprint: string;
  version: string;
  detail: { id: string; name: string; type: string; value: number; deposited: number | null; amount: number | null; currency: string; rate: number | null; ret: number | null; src: string }[];
}

const r0 = (v: number | null) => (v == null || !Number.isFinite(v) ? '' : Math.round(v));
const r2 = (v: number | null) => (v == null || !Number.isFinite(v) ? '' : Math.round(v * 100) / 100);

/**
 * Each holding in one compact JSON cell: {"H4":[value, deposited, amount, currency, rate, return %, source], …}
 * (ILS rounded to whole shekels; about 1 KB for 30 holdings).
 */
export function detailCell(x: Snapshot): string {
  const o: Record<string, Cell[]> = {};
  for (const h of x.detail) o[h.id || h.name] = [r0(h.value), r0(h.deposited), r2(h.amount), h.currency, h.rate == null ? '' : Math.round(h.rate * 10000) / 10000, r2(h.ret), h.src];
  return JSON.stringify(o);
}

export function historyRow(x: Snapshot): Cell[] {
  return [stamp(x.date), x.reason, r0(x.preTax), r0(x.postTax), r0(x.liquidPostTax), r0(x.pension), r0(x.free), x.retirementYear ?? '', r0(x.atRetirement), x.fingerprint, x.version, detailCell(x)];
}

/**
 * Writes one line: replaces `replaceRow` (the same day's line) or appends. Creates the tab the first time, and
 * brings an older header (without `detail`) up to date. Values are written as typed (RAW), so dates stay text.
 */
export async function writeHistory(c: SheetsClient, tabs: string[], header: string[], x: Snapshot, replaceRow: number | null): Promise<void> {
  if (!tabs.includes(HISTORY_TAB)) await c.addTabs([HISTORY_TAB]);
  if (header.join('|') !== HISTORY_COLS.join('|')) await c.update(a1(HISTORY_TAB, 'A1'), [[...HISTORY_COLS]]);
  if (replaceRow) await c.update(a1(HISTORY_TAB, 'A' + replaceRow), [historyRow(x)], true);
  else await c.append(a1(HISTORY_TAB, 'A1'), [historyRow(x)], true);
}
