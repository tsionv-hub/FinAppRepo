// Better track finder (SPEC v1.41): how each of your official tracks ranks against the same kind of
// track at every company, from one month of the public Gemel-Net / Bituach-Net / Pensia-Net data.
// Pure, apart from fetchPeers.

import { trackKind, type TrackKind } from '../model/kind';
import { API, RESOURCES, type Db } from './gov';

/** One track in the official data, for comparison. */
export interface Peer {
  db: Db;
  id: number;
  name: string;
  /** The kind of fund it is in: study funds, investment provident funds, comprehensive pension, … (raw official text, or makifa/klalit for pension). */
  family: string;
  kind: TrackKind;
  avg5: number | null;
  avg3: number | null;
  /** Average management fee members pay, %. */
  fee: number | null;
  /** Fund size, millions of ILS. */
  assetsM: number;
}

type Rec = Record<string, unknown>;
const n = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : v == null || v === '' ? null : Number.isFinite(+String(v)) ? +String(v) : null);

/** Pension funds: comprehensive (מקיפה) or general (כללית); the others: the official classification. */
export function familyOf(db: Db, r: Rec): string {
  if (db === 'pensia') {
    const s = String(r.PARENT_COMPANY_NAME ?? '') + ' ' + String(r.FUND_NAME ?? '');
    return /מקיפה/.test(s) ? 'makifa' : /כללית/.test(s) ? 'klalit' : 'pension';
  }
  return String(r.FUND_CLASSIFICATION ?? '').trim() || db;
}

/** One month of records → peers (the latest month per fund, if several are given). */
export function peersFrom(db: Db, records: Rec[]): Peer[] {
  const best = new Map<number, Rec>();
  for (const r of records) {
    const id = n(r.FUND_ID), p = n(r.REPORT_PERIOD);
    if (id == null || p == null) continue;
    const prev = best.get(id);
    if (!prev || (n(prev.REPORT_PERIOD) ?? 0) < p) best.set(id, r);
  }
  return [...best.values()].map((r) => {
    const assets = n(r.TOTAL_ASSETS) ?? 0;
    const stocks = n(r.STOCK_MARKET_EXPOSURE);
    const name = String(r.FUND_NAME ?? '').replace(/\s+/g, ' ').trim();
    return {
      db, id: n(r.FUND_ID)!, name, family: familyOf(db, r),
      kind: trackKind(name, stocks != null && assets ? (100 * stocks) / assets : null),
      avg5: n(r.AVG_ANNUAL_YIELD_TRAILING_5YRS), avg3: n(r.AVG_ANNUAL_YIELD_TRAILING_3YRS),
      fee: n(r.AVG_ANNUAL_MANAGEMENT_FEE), assetsM: assets,
    };
  });
}

/** Fetches one month (the given YYYYMM) of every track in one database. */
export async function fetchPeers(db: Db, period: number, fetchFn: typeof fetch = fetch): Promise<Peer[]> {
  const q = new URLSearchParams({ resource_id: RESOURCES[db], filters: JSON.stringify({ REPORT_PERIOD: period }), limit: '32000' });
  const r = await fetchFn(API + '?' + q.toString());
  if (!r.ok) throw new Error('data.gov.il ' + r.status);
  const j = (await r.json()) as { success?: boolean; result?: { records?: Rec[] } };
  if (!j.success) throw new Error('data.gov.il: no result');
  return peersFrom(db, j.result?.records ?? []);
}

/** Where one track stands among its peers. */
export interface Standing {
  mine: Peer;
  /** Ranked by the 5-year average, or the 3-year one when the track has no 5-year history. */
  by: 'avg5' | 'avg3';
  /** 1 = best. */
  rank: number;
  of: number;
  /** 0 = worst, 1 = best. */
  pctile: number;
  median: number;
  best: number;
  worst: number;
  /** Peers' median member fee, %. */
  feeMedian: number | null;
  /** The best few peers (not the track itself). */
  top: Peer[];
}

const sameKind = (a: TrackKind, b: TrackKind) => a.kind === b.kind && (a.age ?? '') === (b.age ?? '');
const median = (v: number[]) => {
  const s = [...v].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

/**
 * The track's standing among tracks of the same kind in the same kind of fund. Tracks under
 * `minAssetsM` (millions of ILS) are left out as too small to judge, the track itself always counts.
 * Null when it has neither a 5- nor a 3-year figure, or fewer than 3 peers to compare.
 */
export function standing(mine: Peer, all: Peer[], minAssetsM = 20, topN = 3): Standing | null {
  const by: 'avg5' | 'avg3' | null = mine.avg5 != null ? 'avg5' : mine.avg3 != null ? 'avg3' : null;
  if (!by) return null;
  const group = all.filter((p) => p.db === mine.db && p.family === mine.family && sameKind(p.kind, mine.kind) && p[by] != null && (p.id === mine.id || p.assetsM >= minAssetsM));
  if (!group.some((p) => p.id === mine.id)) group.push(mine);
  if (group.length < 3) return null;
  group.sort((a, b) => b[by]! - a[by]! || b.assetsM - a.assetsM);
  const rank = group.findIndex((p) => p.id === mine.id) + 1;
  const v = group.map((p) => p[by]!);
  const fees = group.map((p) => p.fee).filter((f): f is number => f != null);
  return {
    mine, by, rank, of: group.length, pctile: group.length > 1 ? (group.length - rank) / (group.length - 1) : 1,
    median: median(v), best: v[0], worst: v[v.length - 1], feeMedian: fees.length ? median(fees) : null,
    top: group.filter((p) => p.id !== mine.id).slice(0, topN),
  };
}
