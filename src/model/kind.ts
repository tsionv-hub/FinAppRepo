// Investment type of a holding (SPEC v1.40): read from its official track names, else its stock share,
// else its holding type. Pure: the UI turns the kinds into words.

import type { Holding, Official, PensionFund } from './types';

export type InvKind =
  | 'stocks' | 'general' | 'bonds' | 'sp500' | 'index' | 'halacha' | 'money' | 'age'
  | 'etf' | 'cash' | 'single' | 'unknown';

/** One track's kind, with the age band for age-based tracks (e.g. "≤50", "50–60", "60+"). */
export interface TrackKind {
  kind: InvKind;
  age?: string;
}

/** Kind of one official track, from its Hebrew name; its stock share decides when the name doesn't. */
export function trackKind(name: string, stocksPct: number | null): TrackKind {
  const n = name.replace(/\s+/g, ' ');
  let m = n.match(/לבני (\d+) ומטה/);
  if (m) return { kind: 'age', age: '≤' + m[1] };
  m = n.match(/לבני (\d+) ?(?:-|עד) ?(\d+)/);
  if (m) return { kind: 'age', age: m[1] + '–' + m[2] };
  m = n.match(/לבני (\d+) ומעלה/);
  if (m) return { kind: 'age', age: m[1] + '+' };
  if (/S&P ?500/i.test(n)) return { kind: 'sp500' };
  if (/עוקב מדד/.test(n)) return { kind: 'index' };
  if (/הלכ|שריעה/.test(n)) return { kind: 'halacha' };
  if (/כספי|שקלי/.test(n)) return { kind: 'money' };
  // "bonds up to 25% stocks" and the like are bond tracks.
  if (/אג"?ח|אגח/.test(n)) return { kind: 'bonds' };
  if (/מניות/.test(n)) return { kind: 'stocks' };
  if (/כללי/.test(n)) return { kind: 'general' };
  if (stocksPct != null) return { kind: stocksPct >= 85 ? 'stocks' : stocksPct >= 30 ? 'general' : 'bonds' };
  return { kind: 'unknown' };
}

/** A holding's or pension fund's tracks' kinds (once each, in track order). */
export function kindsOf(x: Holding | PensionFund): TrackKind[] {
  const tracks: { o: Official | null }[] = x.official ?? [];
  const found = tracks.filter((t) => t.o).map((t) => trackKind(t.o!.name, t.o!.stocksPct));
  if (!found.length) {
    const type = 'type' in x ? x.type : 'Pension';
    const k: InvKind = type === 'Brokerage' ? 'etf' : type === 'Cash' ? 'cash' : type === 'Stocks' || type === 'Stocks (unvested)' ? 'single' : 'unknown';
    return [{ kind: k }];
  }
  const seen = new Set<string>();
  return found.filter((k) => {
    const id = k.kind + (k.age ?? '');
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}
