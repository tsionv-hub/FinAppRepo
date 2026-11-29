// Deposits (optional Deposits tab): money put into a holding on a date.
// Pure functions: parsing, and the yearly return a holding's value implies.

import { blank, num, table, type Rows } from './parse';

export interface Deposit {
  id: string;
  holdingId: string;
  /** YYYY-MM-DD */
  date: string;
  /** In the deposit's own currency. */
  amount: number;
  currency: string;
  notes: string;
  /** 1-based sheet row. */
  row: number;
}

const pad = (n: number) => String(n).padStart(2, '0');

/**
 * A date cell as YYYY-MM-DD. Accepts 2026-07-01, 1/7/2026 or 1.7.2026 (day first,
 * as in Israel), and a spreadsheet serial number (days since 1899-12-30).
 */
export function parseDate(v: unknown): string | null {
  if (v == null || v === '') return null;
  if (typeof v === 'number' && v > 20000 && v < 80000) {
    const d = new Date(Date.UTC(1899, 11, 30) + Math.round(v) * 86400000);
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  }
  const s = String(v).trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
  if (m) return `${m[1]}-${pad(+m[2])}-${pad(+m[3])}`;
  m = /^(\d{1,2})[./](\d{1,2})[./](\d{2,4})$/.exec(s);
  if (m) {
    const y = m[3].length === 2 ? 2000 + +m[3] : +m[3];
    return `${y}-${pad(+m[2])}-${pad(+m[1])}`;
  }
  return null;
}

export function parseDeposits(rows: Rows): Deposit[] {
  return table(rows)
    .filter((x) => !blank(x.holding_id) && parseDate(x.date) && num(x.amount) !== 0)
    .map((x) => ({
      id: String(x.deposit_id ?? '').trim(),
      holdingId: String(x.holding_id).trim(),
      date: parseDate(x.date)!,
      amount: num(x.amount),
      currency: String(x.currency ?? '').trim() || 'ILS',
      notes: String(x.notes ?? '').trim(),
      row: x._row,
    }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

const DAY = 86400000;
const years = (from: string, to: Date) => (to.getTime() - Date.parse(from + 'T00:00:00Z')) / DAY / 365.25;

/**
 * The yearly return that turns these deposits into today's value (money-weighted,
 * like XIRR). Null when it can't be told: no deposits, under ~2 months of history,
 * or no value.
 */
export function impliedReturn(deposits: { date: string; amount: number }[], value: number, today: Date): number | null {
  if (!deposits.length || value <= 0) return null;
  const span = Math.max(...deposits.map((d) => years(d.date, today)));
  if (span < 0.15) return null;
  const fv = (r: number) => deposits.reduce((a, d) => a + d.amount * Math.pow(1 + r, Math.max(0, years(d.date, today))), 0);
  let lo = -0.95;
  let hi = 5;
  if (fv(lo) > value || fv(hi) < value) return null;
  for (let i = 0; i < 100; i++) {
    const mid = (lo + hi) / 2;
    if (fv(mid) > value) hi = mid;
    else lo = mid;
  }
  return (lo + hi) / 2;
}

/** Which official figure a pill shows: 5-year or 3-year yearly average, or the return since January. */
export type OfficialPeriod = 'avg5' | 'avg3' | 'ytd';

/** What a holding's return pill shows (v1.32; official fallback periods v1.33). */
export type ReturnBadge =
  | { kind: 'year'; pct: number }
  | { kind: 'since'; pct: number; since: string }
  | { kind: 'official'; pct: number; period: OfficialPeriod };

/**
 * The best official figure for a fund split between tracks (weights `w`): the longest period
 * every track has (5-year, then 3-year, then since January), so new tracks still get a figure.
 * When no period covers every track, the one covering the most weight (longer first on a tie).
 */
export function officialBest(tracks: { w: number; o: Partial<Record<OfficialPeriod, number | null>> | null }[]): { pct: number; period: OfficialPeriod } | null {
  const ts = tracks.filter((x) => x.o && x.w > 0);
  if (!ts.length) return null;
  const periods: OfficialPeriod[] = ['avg5', 'avg3', 'ytd'];
  const cover = (k: OfficialPeriod) => ts.filter((x) => x.o![k] != null).reduce((a, x) => a + x.w, 0);
  const total = ts.reduce((a, x) => a + x.w, 0);
  const full = periods.find((k) => cover(k) >= total - 1e-9);
  const k = full ?? periods.reduce((best, p) => (cover(p) > cover(best) ? p : best), periods[0]);
  const v = ts.filter((x) => x.o![k] != null);
  const w = v.reduce((a, x) => a + x.w, 0);
  return w ? { pct: v.reduce((a, x) => a + x.w * x.o![k]!, 0) / w, period: k } : null;
}

/**
 * The return to show for a holding, best source first:
 * - cash: none (it isn't an investment);
 * - your own deposits: per year once the first one is a year old; before that, the plain
 *   return since then (a few months annualized would look far too big or too small);
 * - otherwise the fund's official figure (Gemel-Net / Bituach-Net / Pensia-Net): 5-year average,
 *   else 3-year, else since January (new tracks have no long history yet);
 * - otherwise none.
 */
export function returnBadge(
  type: string,
  deposits: { date: string; amount: number }[],
  value: number,
  today: Date,
  official: { pct: number; period: OfficialPeriod } | null,
): ReturnBadge | null {
  if (type === 'Cash') return null;
  if (deposits.length && value > 0) {
    const first = deposits.reduce((a, d) => (d.date < a ? d.date : a), deposits[0].date);
    const span = years(first, today);
    if (span >= 1) {
      const r = impliedReturn(deposits, value, today);
      if (r != null) return { kind: 'year', pct: r * 100 };
    } else if (span >= 7 / 365.25) {
      const paid = deposits.reduce((a, d) => a + d.amount, 0);
      if (paid > 0) return { kind: 'since', pct: (value / paid - 1) * 100, since: first };
    }
  }
  return official ? { kind: 'official', pct: official.pct, period: official.period } : null;
}

/** Next free "D<n>" id. */
export function nextDepositId(existing: string[]): string {
  return nextId('D', existing);
}

/** An Intel (employer) share grant (optional Grants tab). */
export interface Grant {
  id: string;
  holdingId: string;
  /** YYYY-MM-DD */
  date: string;
  shares: number;
  notes: string;
}

export function parseGrants(rows: Rows): Grant[] {
  return table(rows)
    .filter((x) => parseDate(x.date) && num(x.shares) !== 0)
    .map((x) => ({
      id: String(x.grant_id ?? '').trim(),
      holdingId: String(x.holding_id ?? '').trim(),
      date: parseDate(x.date)!,
      shares: num(x.shares),
      notes: String(x.notes ?? '').trim(),
    }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

/** Next free id with this prefix, e.g. D7 or GR3. */
export function nextId(prefix: string, existing: string[]): string {
  let max = 0;
  const re = new RegExp('^' + prefix + '(\\d+)$');
  for (const id of existing) {
    const m = re.exec(id);
    if (m) max = Math.max(max, +m[1]);
  }
  return prefix + (max + 1);
}
