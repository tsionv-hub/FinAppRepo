// Live quotes (SPEC v1.46): the USD → ILS rate and the share price of your stock grant, shown as two pills at
// the top of the app and re-read from the sheet every 10 seconds while the app is open.
// They come from the sheet's own GOOGLEFINANCE cells (Settings USD; the stock holding's ticker × quantity),
// so no other service is called. Optional Settings keys add the day's change:
//   usd_prev_close   e.g. =INDEX(GOOGLEFINANCE("CURRENCY:USDILS","price",WORKDAY(TODAY(),-1)),2,2)
//   stock_change_pct e.g. =GOOGLEFINANCE("NASDAQ:INTC","changepct")
// Pure, apart from readQuotes.

import type { Cell, Rows } from '../model/parse';
import { a1, SheetsClient } from './api';

export interface Quote {
  /** "USD/ILS" or the ticker symbol, e.g. "INTC". */
  label: string;
  value: number;
  /** Currency the value is in ("ILS" for the rate, the holding's currency for the share). */
  currency: string;
  /** Change since the previous close, %; null when the sheet doesn't say. */
  changePct: number | null;
}

const s = (v: Cell) => String(v ?? '').trim();
const n = (v: Cell): number | null => {
  const x = typeof v === 'number' ? v : parseFloat(s(v).replace(/,/g, ''));
  return Number.isFinite(x) ? x : null;
};

/** The two quotes from the Settings and Holdings rows as read (values). Missing ones are left out. */
export function quotes(settings: Rows, holdings: Rows): Quote[] {
  const kv: Record<string, Cell> = {};
  for (const r of settings) if (s(r?.[0])) kv[s(r[0])] = r[1];
  const out: Quote[] = [];
  const usd = n(kv.USD);
  if (usd && usd > 0) {
    const prev = n(kv.usd_prev_close);
    out.push({ label: 'USD/ILS', value: usd, currency: 'ILS', changePct: prev && prev > 0 ? ((usd - prev) / prev) * 100 : null });
  }
  // The stock: the first vested "Stocks" holding with a ticker and a quantity (price = amount ÷ quantity).
  const head = (holdings[0] ?? []).map(s);
  const c = (k: string) => head.indexOf(k);
  for (const r of holdings.slice(1)) {
    if (s(r[c('type')]) !== 'Stocks' || !s(r[c('ticker')])) continue;
    const q = n(r[c('quantity')]), amt = n(r[c('current_amount')]);
    if (!q || q <= 0 || amt == null) continue;
    const pct = n(kv.stock_change_pct);
    out.push({ label: s(r[c('ticker')]).split(':').pop()!, value: amt / q, currency: s(r[c('currency')]) || 'USD', changePct: pct });
    break;
  }
  return out;
}

/** Re-reads just the two tabs the quotes come from (one small request). */
export async function readQuotes(c: SheetsClient): Promise<Quote[]> {
  const [st, h] = await c.batchGet([a1('Settings', 'A:B'), a1('Holdings')]);
  return quotes(st, h);
}
