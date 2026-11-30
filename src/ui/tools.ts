// Supporting tools window (SPEC v1.37): a full-screen window opened from the 🧰 button at the end of
// the main screen. Each tool is a panel in it; new tools go here, not on the main screen.
// Tools: ⚖️ Fees vs return (src/ui/feecheck.ts), 📈 Holdings side by side, 🏷️ Fees per holding,
// 🔍 Better track finder (v1.41), ➕ Where to put new money (v1.41).

import { kindsOf, netReturn, placeMoney, shortName, type Holding, type PensionFund, type TrackKind } from '../model';
import { standing, type Peer, type Standing } from '../official/peers';
import type { Db } from '../official/gov';
import { t } from './i18n';
import { bestSource, costTotal, type BestSrc } from '../official/gov';
const BS = { official: 'bsOfficial', mixed: 'bsMixed', estimate: 'bsEstimate', default: 'bsDefault' } as const;
const ICON: Record<BestSrc, string> = { official: '🏛️', mixed: '🏛️✏️', estimate: '✏️', default: '⚪' };

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const esc = (s: string) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const ils = (v: number) => '⁦₪' + Math.round(v).toLocaleString('en-US') + '⁩';
const pct = (v: number | null | undefined, d = 2) => (v == null ? '–' : (Math.round(v * 10 ** d) / 10 ** d).toFixed(d).replace(/\.?0+$/, '') + '%');
const short = (v: number) => (v >= 1e6 ? '₪' + (v / 1e6).toFixed(v >= 1e7 ? 0 : 1) + 'M' : v >= 1e3 ? '₪' + Math.round(v / 1e3) + 'K' : '₪' + Math.round(v));

interface Ctx {
  holdings: Holding[];
  pension: PensionFund[];
  /** Scenario share of the return (Params.returnFactor). */
  factor: number;
  scenario: string;
  /** Yearly inflation (fraction) when the app shows today's money, else null. */
  inflation: number | null;
  /** The main projection, month by month (slot balances, nominal), for the "as in your projection" method. */
  snaps?: { S: { b: number; h: Holding }[] }[];
  /** Each pension fund's projected balance, month by month (nominal). */
  pensionBal?: number[][];
  /** Capital gains and income tax rates (fractions). */
  cgTax?: number;
  incomeTax?: number;
  /** Goals ahead: display name and months from now. */
  goals?: { name: string; months: number }[];
  /** Every official track of one database for one month (live data, or made-up ones in example mode). */
  peers?: (db: Db, period: number) => Promise<Peer[]>;
}
let ctx: Ctx | null = null;

/** Called after every render of the main screen; draws only what's open. */
export function renderTools(c: Ctx): void {
  ctx = c;
  if ($<HTMLDialogElement>('toolsDlg').open) draw();
}

function draw(): void {
  if ($<HTMLDetailsElement>('tProj').open) drawProj();
  if ($<HTMLDetailsElement>('tFees').open) drawFees();
  if ($<HTMLDetailsElement>('tFind').open) drawFind();
  if ($<HTMLDetailsElement>('tPlace').open) drawPlace();
}

// ---------- 📈 Holdings side by side ----------

/** One line: a holding or pension fund growing at its own net return, nothing added or taken out. */
interface Line {
  key: string;
  name: string;
  kind: string;
  start: number;
  /** Yearly return before fees, %, and the fee on balance, %. */
  ret: number;
  fee: number;
  /** Yearly return the line grows at, %, under the chosen return basis. */
  net: number;
  fund: boolean;
  h?: Holding;
  /** Pension fund index. */
  pi?: number;
  /** Where the best 5-year return comes from. */
  src: BestSrc;
  /** Investment type(s) of its tracks. */
  kinds: TrackKind[];
}

/** 🌱 growth only, or 🗓️ the balance from the main projection (savings, goals, withdrawals). */
type Method = 'growth' | 'proj';
/** Return the growth-only lines use: the scenario's share after your fee, the full return after your fee, or before fees. */
type Basis = 'scen' | 'full' | 'gross';
let method: Method = 'growth';
let basis: Basis = 'scen';
/** Years actually drawn (the projection method stops where the main projection does). */
let yEnd = 20;

/** Holdings that are hidden in the chart (by key); remembered while the app runs. */
const hidden = new Set<string>();
let hiddenInit = false;
/** Start every line at ₪100K (the default), or at its real balance. */
let normalize = true;
let years = 20;
let lines: Line[] = [];
let series: number[][] = [];

const FUND_TYPES = ['Study fund', 'Investment fund', 'Savings plan', 'Brokerage'];
/** A line with no return (cash, a stock grant at 0%): never picked by All or Funds. */
const zero = (l: Line) => !(l.ret > 0);
const KIND = { stocks: 'ikStocks', general: 'ikGeneral', bonds: 'ikBonds', sp500: 'ikSP', index: 'ikIndex', halacha: 'ikHal', money: 'ikMoney', age: 'ikAge', etf: 'ikEtf', cash: 'ikCash', single: 'ikSingle', unknown: 'ikUnk' } as const;
/** "Stocks", "Stocks + Age-based ≤50", … */
const kindText = (ks: TrackKind[]) => ks.map((k) => t(KIND[k.kind], { a: k.age ?? '' })).join(' + ');

function buildLines(c: Ctx): Line[] {
  const out: Line[] = [];
  c.holdings.forEach((h, i) => {
    if (h.synthetic || !(h.value > 0)) return;
    const fee = h.feePct ?? 0;
    const net = basis === 'scen' ? netReturn(h, c.factor) : basis === 'full' ? h.ret - fee : h.ret;
    out.push({ key: 'h:' + (h.id || i), name: shortName(h), kind: h.type, start: h.value, ret: h.ret, fee, net, fund: FUND_TYPES.includes(h.type), h, src: bestSource(h), kinds: kindsOf(h) });
  });
  c.pension.forEach((p, i) => {
    if (!(p.balance > 0)) return;
    // The pension projection uses the full return (no scenario share), less the fee on balance.
    const net = basis === 'gross' ? p.returnPct : p.returnPct - p.accumulationFeePct;
    out.push({ key: 'p:' + i, name: p.name, kind: 'Pension', start: p.balance, ret: p.returnPct, fee: p.accumulationFeePct, net, fund: true, pi: i, src: bestSource(p), kinds: kindsOf(p) });
  });
  return out;
}

/** Colour slot and dash per line: 8 colours, then the same colours dashed, then dotted. */
const style = (i: number) => ({ c: 'var(--c' + ((i % 8) + 1) + ')', dash: i < 8 ? '' : i < 16 ? '6 4' : '2 3' });

function drawProj(): void {
  if (!ctx) return;
  lines = buildLines(ctx);
  if (!hiddenInit) {
    // Start with the funds; cash, stocks and anything at 0% can be switched on by hand.
    for (const l of lines) if (!l.fund || zero(l)) hidden.add(l.key);
    hiddenInit = true;
  }
  const infl = ctx.inflation;
  const defl = (y: number) => (infl ? Math.pow(1 + infl, y) : 1);
  const c = ctx;
  if (method === 'proj' && c.snaps?.length) {
    // The main projection's balances, sampled each year; it ends where the projection ends.
    const pens = (c.pensionBal ?? []).map((b) => Math.floor((b.length - 1) / 12));
    yEnd = Math.max(1, Math.min(years, Math.floor((c.snaps.length - 1) / 12), ...lines.filter((l) => l.pi != null).map((l) => pens[l.pi!] ?? years)));
    series = lines.map((l) => {
      const scale = normalize ? 100000 / l.start : 1;
      const out: number[] = [];
      for (let y = 0; y <= yEnd; y++) {
        const b = l.h ? (c.snaps![y * 12].S.find((x) => x.h === l.h)?.b ?? 0) : (c.pensionBal?.[l.pi!]?.[y * 12] ?? 0);
        out.push((b * scale) / defl(y));
      }
      return out;
    });
  } else {
    yEnd = years;
    series = lines.map((l) => {
      const s0 = normalize ? 100000 : l.start;
      const out: number[] = [];
      for (let y = 0; y <= years; y++) out.push((s0 * Math.pow(1 + l.net / 100, y)) / defl(y));
      return out;
    });
  }
  $('tpNorm').setAttribute('aria-pressed', String(normalize));
  $('tpAbs').setAttribute('aria-pressed', String(!normalize));
  document.querySelectorAll<HTMLButtonElement>('#tpMeth button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.m === method)));
  document.querySelectorAll<HTMLButtonElement>('#tpBasis button').forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset.b === basis));
    b.disabled = method === 'proj';
  });
  $('tpBasisW').hidden = method === 'proj';
  document.querySelectorAll<HTMLButtonElement>('#tpYrs button').forEach((b) => b.setAttribute('aria-pressed', String(+b.dataset.y! === years)));
  $('tpChart').innerHTML = chartSvg();
  // The list doubles as the legend: sorted by the yearly return (highest first; size breaks ties), tap to show or hide.
  const order = lines.map((_, i) => i).sort((a, b) => lines[b].net - lines[a].net || series[b][yEnd] - series[a][yEnd]);
  $('tpList').innerHTML = order.map((i) => {
    const l = lines[i], st = style(i), off = hidden.has(l.key);
    return `<button type="button" class="tpi${off ? ' off' : ''}" data-k="${esc(l.key)}" aria-pressed="${!off}">`
      + `<svg width="22" height="10" aria-hidden="true"><line x1="1" x2="21" y1="5" y2="5" stroke="${st.c}" stroke-width="3" stroke-dasharray="${st.dash}"/></svg>`
      + `<span class="tpn">${esc(l.name)}<span class="tpk">${esc(kindText(l.kinds))}</span></span><span class="tpr" title="${esc(t(BS[l.src]))}">${ICON[l.src]} ${pct(l.net)}</span><b>${short(series[i][yEnd])}</b></button>`;
  }).join('');
  const shown = lines.filter((l) => !hidden.has(l.key)).length;
  $('tpCount').textContent = t('tpShown', { n: shown, m: lines.length });
  $('tpNote').textContent = (method === 'proj' && yEnd < years ? t('tpEnds', { y: yEnd }) + ' ' : '') + (infl ? t('tpReal') : '');
  $('tpSrc').textContent = t('bsLegend') + ' ' + t('tpZero');
  $('tpCalc').innerHTML = explain(order.find((i) => !hidden.has(lines[i].key)) ?? order[0]);
}

const sup = (n: number | string) => `<sup>${n}</sup>`;
/** 🧮 How it's calculated: the formula for the chosen method and return, worked through for one line. */
function explain(i: number | undefined): string {
  if (!ctx) return '';
  const c = ctx;
  const l = i == null ? undefined : lines[i];
  const inf = c.inflation ? ' ÷ (1 + ' + pct(c.inflation * 100) + ')' + sup('N') : '';
  const start = normalize ? t('tcStart100') : t('tcStartBal');
  let h = '';
  if (method === 'growth') {
    h += `<p class="tcf">📐 ${esc(t('tcValue'))} = ${esc(start)} × (1 + r)${sup('N')}${inf}</p>`;
    h += `<p>${esc(t(basis === 'scen' ? 'tcRScen' : basis === 'full' ? 'tcRFull' : 'tcRGross', { f: +c.factor.toFixed(3), s: c.scenario }))}</p>`;
    if (l) {
      const r = l.pi != null
        ? (basis === 'gross' ? pct(l.ret) : `${pct(l.ret)} − ${pct(l.fee)}`)
        : basis === 'scen' ? `${pct(l.ret)} × ${+c.factor.toFixed(3)} − ${pct(l.fee)}` : basis === 'full' ? `${pct(l.ret)} − ${pct(l.fee)}` : pct(l.ret);
      const s0 = normalize ? 100000 : l.start;
      h += `<p class="tcx">🔎 ${esc(t('tcEx', { n: l.name }))} <span class="lbl">(${esc(t('bsLine', { s: t(BS[l.src]) }))})</span><br><bdi>r = ${r} = <b>${pct(l.net)}</b></bdi><br>`
        + `<bdi>${ils(s0)} × (1 + ${pct(l.net)})${sup(yEnd)}${c.inflation ? ' ÷ (1 + ' + pct(c.inflation * 100) + ')' + sup(yEnd) : ''} = <b>${ils(series[i!][yEnd])}</b></bdi></p>`;
    }
    h += `<p>${esc(t('tcNoFlows'))}</p>`;
  } else {
    h += `<p>🗓️ ${esc(t('tcProj', { f: +c.factor.toFixed(3), s: c.scenario }))}</p><p>${esc(t('tcProjPen'))}</p>`;
    if (normalize) h += `<p>${esc(t('tcProjN'))}</p>`;
    if (l) h += `<p class="tcx">🔎 ${esc(t('tcExP', { n: l.name, a: ils(l.start).replace(/[⁦⁩]/g, ''), y: yEnd, b: ils(series[i!][yEnd] * (normalize ? l.start / 100000 : 1)).replace(/[⁦⁩]/g, '') }))}</p>`;
  }
  if (c.inflation) h += `<p>${esc(t('tcInfl', { i: pct(c.inflation * 100) }))}</p>`;
  return h;
}

const G = { W: 380, H: 230, l: 44, r: 10, t: 10, b: 24 };

function chartSvg(): string {
  const { W, H, l, r, t: top, b } = G;
  const vis = lines.map((_, i) => i).filter((i) => !hidden.has(lines[i].key));
  if (!vis.length) return `<p class="dnote">${esc(t('tpNone'))}</p>`;
  const mxv = Math.max(...vis.map((i) => Math.max(...series[i])));
  const p = Math.pow(10, Math.floor(Math.log10(mxv || 1)));
  const mx = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find((s) => mxv / p <= s)! * p;
  const X = (y: number) => l + (y / yEnd) * (W - l - r);
  const Y = (v: number) => top + (1 - v / mx) * (H - top - b);
  let s = '';
  for (let k = 0; k <= 4; k++) {
    const v = (mx * k) / 4;
    s += `<line x1="${l}" x2="${W - r}" y1="${Y(v)}" y2="${Y(v)}" stroke="var(--ln)"/><text x="${l - 6}" y="${Y(v) + 4}" text-anchor="end">${short(v)}</text>`;
  }
  const step = yEnd <= 10 ? 2 : yEnd <= 20 ? 5 : 10;
  for (let y = 0; y <= yEnd; y += step) s += `<text x="${X(y)}" y="${H - 6}" text-anchor="${y === 0 ? 'start' : y === yEnd ? 'end' : 'middle'}">${y === 0 ? esc(t('fcToday')) : t('fcY', { y })}</text>`;
  for (const i of vis) {
    const st = style(i);
    s += `<path d="${series[i].map((v, y) => (y ? 'L' : 'M') + X(y).toFixed(1) + ' ' + Y(v).toFixed(1)).join('')}" fill="none" stroke="${st.c}" stroke-width="2.2" stroke-dasharray="${st.dash}" stroke-linejoin="round"/>`;
  }
  s += `<line id="tpCross" x1="0" x2="0" y1="${top}" y2="${H - b}" stroke="var(--mu)" stroke-dasharray="3 3" visibility="hidden"/>`;
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(t('tpT'))}">${s}</svg>`;
}

function hover(ev: MouseEvent | TouchEvent): void {
  const svg = $('tpChart').querySelector('svg');
  if (!svg) return;
  const box = svg.getBoundingClientRect();
  const cx = (('touches' in ev ? ev.touches[0].clientX : ev.clientX) - box.left) * (G.W / box.width);
  const y = Math.max(0, Math.min(yEnd, Math.round(((cx - G.l) / (G.W - G.l - G.r)) * yEnd)));
  const x = G.l + (y / yEnd) * (G.W - G.l - G.r);
  const cross = svg.querySelector('#tpCross');
  cross?.setAttribute('x1', String(x));
  cross?.setAttribute('x2', String(x));
  cross?.setAttribute('visibility', 'visible');
  const vis = lines.map((_, i) => i).filter((i) => !hidden.has(lines[i].key)).sort((a, b) => series[b][y] - series[a][y]);
  const tip = $('tpTip');
  tip.innerHTML = `<b>${y === 0 ? esc(t('fcToday')) : esc(t('fcYear', { y }))}</b>`
    + vis.slice(0, 8).map((i) => `<br><i class="sw" style="background:${style(i).c}"></i>${esc(lines[i].name)} <b>${ils(series[i][y])}</b>`).join('')
    + (vis.length > 8 ? `<br>${esc(t('tpMore', { n: vis.length - 8 }))}` : '');
  tip.hidden = false;
  const px = (x / G.W) * box.width;
  tip.style.left = (px > box.width / 2 ? Math.max(0, px - tip.offsetWidth - 10) : Math.min(px + 10, box.width - tip.offsetWidth)) + 'px';
}

// ---------- 🏷️ Fees per holding ----------

interface FeeRow {
  name: string;
  kind: string;
  value: number;
  /** % a year on the balance, % on deposits (null = not known). */
  bal: number | null;
  dep: number | null;
  /** Shekels a year: balance fee on today's balance, plus the deposit fee on a year of deposits where known. */
  ils: number;
  /** expected_yearly_cost, weighted when it lists several funds (null = not known). */
  cost: number | null;
}

export function feeRows(holdings: Holding[], pension: PensionFund[]): FeeRow[] {
  const rows: FeeRow[] = [];
  for (const h of holdings) {
    // Cash, stock grants and the app's own reinvestment line carry no fees.
    if (h.synthetic || h.type === 'Cash' || h.type === 'Stocks' || h.type === 'Stocks (unvested)' || !(h.value > 0)) continue;
    const bal = h.info?.managementFeePct ?? h.feePct ?? null;
    rows.push({ name: shortName(h), kind: h.type, value: h.value, bal, dep: h.info?.depositFeePct ?? null, ils: (h.value * (bal ?? 0)) / 100, cost: costTotal(h.info?.expectedCost ?? '') });
  }
  for (const p of pension) {
    if (!(p.balance > 0)) continue;
    rows.push({
      name: p.name, kind: 'Pension', value: p.balance, bal: p.accumulationFeePct, dep: p.depositFeePct,
      ils: (p.balance * p.accumulationFeePct) / 100 + (p.monthlyDeposit * 12 * p.depositFeePct) / 100, cost: costTotal(p.expectedCost ?? ''),
    });
  }
  return rows.sort((a, b) => b.ils - a.ils);
}

function drawFees(): void {
  if (!ctx) return;
  const rows = feeRows(ctx.holdings, ctx.pension);
  const tot = rows.reduce((a, r) => a + r.ils, 0);
  const val = rows.reduce((a, r) => a + r.value, 0);
  const balRows = rows.filter((r) => r.bal != null);
  const avg = balRows.reduce((a, r) => a + r.value * r.bal!, 0) / (balRows.reduce((a, r) => a + r.value, 0) || 1);
  // Shade the balance fee: green at 0.3% or less, amber to 0.7%, red above.
  const lvl = (v: number | null) => (v == null ? '' : v <= 0.3 ? ' lo' : v <= 0.7 ? ' mid' : ' hi');
  $('tfTiles').innerHTML = `<span class="stat"><span class="lbl">${esc(t('tfTot'))}</span><b>${ils(tot)}</b></span>`
    + `<span class="stat"><span class="lbl">${esc(t('tfAvg'))}</span><b>${pct(avg)}</b></span>`;
  // Three columns, so it fits a phone: the holding, its fees (on balance, with the deposit fee under it), ₪ a year.
  $('tfTbl').innerHTML = `<colgroup><col><col class="tfcol2"><col class="tfcol3"></colgroup><thead><tr><th>${esc(t('tfH'))}</th><th>${esc(t('tfFees'))}</th><th>${esc(t('tfIls'))}</th></tr></thead><tbody>`
    + rows.map((r) => `<tr><td><b>${esc(r.name)}</b><span class="lbl">${ils(r.value)}${r.cost != null ? ' · ' + esc(t('tfCost', { c: pct(r.cost) })) : ''}</span></td>`
      + `<td class="fee${lvl(r.bal)}"><bdi>${pct(r.bal)}</bdi><span class="lbl">${esc(t('tfDepS', { d: pct(r.dep) }))}</span></td><td><bdi>${ils(r.ils)}</bdi></td></tr>`).join('')
    + `</tbody><tfoot><tr><td>${esc(t('tfSum', { n: rows.length }))}<span class="lbl">${ils(val)}</span></td><td><bdi>${pct(avg)}</bdi><span class="lbl">${esc(t('tfAvgS'))}</span></td><td><bdi>${ils(tot)}</bdi></td></tr></tfoot>`;
}

// ---------- 🔍 Better track finder ----------

/** Peers per database and month, fetched once per visit. */
const peerCache = new Map<string, Promise<Peer[]>>();
let findSeq = 0;

const FAMILY: Record<string, string> = {
  'קרנות השתלמות': 'tkfStudy', 'קופת גמל להשקעה': 'tkfInv', 'קופת גמל להשקעה - חסכון לילד': 'tkfKid',
  'תגמולים ואישית לפיצויים': 'tkfProv', makifa: 'tkfMak', klalit: 'tkfKl', 'פוליסות שהונפקו החל משנת 2004': 'tkfPol',
};
const famText = (f: string) => (FAMILY[f] ? t(FAMILY[f] as 'tkfStudy') : t('tkfOther'));

interface FindItem { name: string; share: number; st: Standing; yourFee: number | null; /** Money in this track today (the holding's value × its share). */ amount: number }

function drawFind(): void {
  if (!ctx) return;
  const c = ctx;
  const body = $('tkBody');
  // Every official track you hold, with the database it was found in.
  const want: { name: string; share: number; db: Db; id: number; period: number; fee: number | null; amount: number }[] = [];
  for (const h of c.holdings) for (const x of h.official ?? []) if (x.o) want.push({ name: shortName(h), share: x.w, db: x.o.db, id: x.id, period: x.o.period, fee: h.info?.managementFeePct ?? h.feePct ?? null, amount: h.value * x.w });
  for (const p of c.pension) for (const x of p.official ?? []) if (x.o) want.push({ name: p.name, share: x.w, db: 'pensia', id: x.id, period: x.o.period, fee: p.accumulationFeePct, amount: p.balance * x.w });
  if (!want.length) {
    body.innerHTML = `<p class="dnote">${esc(t('tkNone'))}</p>`;
    return;
  }
  if (!c.peers) return;
  body.innerHTML = `<p class="dnote">⏳ ${esc(t('tkLoading'))}</p>`;
  const seq = ++findSeq;
  const dbs = [...new Set(want.map((w) => w.db + ':' + w.period))];
  Promise.all(dbs.map((k) => {
    if (!peerCache.has(k)) {
      const [db, period] = k.split(':');
      const pr = c.peers!(db as Db, +period);
      pr.catch(() => peerCache.delete(k));
      peerCache.set(k, pr);
    }
    return peerCache.get(k)!;
  })).then((lists) => {
    if (seq !== findSeq) return;
    const all = lists.flat();
    const items: FindItem[] = [];
    let missing = 0;
    for (const w of want) {
      const mine = all.find((p) => p.db === w.db && p.id === w.id);
      const st = mine ? standing(mine, all) : null;
      if (st) items.push({ name: w.name, share: w.share, st, yourFee: w.fee, amount: w.amount });
      else missing++;
    }
    items.sort((a, b) => a.st.pctile - b.st.pctile);
    body.innerHTML = items.map(findCard).join('') + (missing ? `<p class="dnote">${esc(t('tkMissing', { n: missing }))}</p>` : '');
  }).catch(() => {
    if (seq === findSeq) body.innerHTML = `<p class="dnote bad">${esc(t('tkErr'))}</p>`;
  });
}

function findCard(x: FindItem): string {
  const s = x.st;
  const q = s.pctile >= 0.75 ? 'q1' : s.pctile >= 0.25 ? 'q2' : 'q3';
  const chip = t(q === 'q1' ? 'tkTop' : q === 'q2' ? 'tkMid' : 'tkLow');
  const by = s.by === 'avg5' ? t('tkBy5') : t('tkBy3');
  const span = s.best - s.worst || 1;
  const X = (v: number) => (((v - s.worst) / span) * 100).toFixed(1);
  const mineV = s.mine[s.by]!;
  return `<div class="tkc ${q}"><div class="tkh"><b>${esc(x.name)}</b><span class="tkamt">${ils(x.amount)}${x.share < 1 ? ` · ${Math.round(x.share * 100)}%` : ''}</span><span class="tkchip ${q}">${esc(chip)}</span></div>`
    + `<div class="lbl tkn">${esc(kindText([s.mine.kind]))} · ${esc(t('ofTrack', { n: s.mine.id }))} · ${esc(s.mine.name)}</div>`
    + `<div class="tkr">🏅 ${esc(t('tkRank', { r: s.rank, n: s.of, k: kindText([s.mine.kind]).replace(/^[A-Z](?=[a-z])/, (c) => c.toLowerCase()), f: famText(s.mine.family), b: by }))}</div>`
    + `<div class="tkbar" aria-hidden="true"><span class="med" style="inset-inline-start:${X(s.median)}%"></span><span class="me" style="inset-inline-start:${X(mineV)}%"></span></div>`
    + `<div class="tkax"><span>${pct(s.worst)}</span><span>${pct(s.best)}</span></div>`
    + `<div class="tkv">${esc(t('tkYours'))} <b>${pct(mineV)}</b> · ${esc(t('tkMed'))} ${pct(s.median)} · ${esc(t('tkBest'))} ${pct(s.best)}</div>`
    + `<div class="tkv">🏷️ ${esc(t('tkFee', { a: pct(s.mine.fee), m: pct(s.feeMedian), y: pct(x.yourFee) }))}</div>`
    + (s.top.length ? `<div class="tkt">${esc(t('tkAlt'))}</div><ol class="tkl">${s.top.map((p) => `<li><span>${esc(p.name)} <span class="lbl">${esc(t('ofTrack', { n: p.id }))}</span></span><b>${pct(p[s.by])}</b><span class="lbl">${esc(t('tkFeeS', { f: pct(p.fee) }))}</span></li>`).join('')}</ol>` : '')
    + `</div>`;
}

// ---------- ➕ Where to put new money ----------

let placeMonthly = false;

function drawPlace(): void {
  if (!ctx) return;
  const c = ctx;
  document.querySelectorAll<HTMLButtonElement>('#tnHow button').forEach((b) => b.setAttribute('aria-pressed', String((b.dataset.h === 'monthly') === placeMonthly)));
  const sel = $('tnGoal') as HTMLSelectElement;
  const keep = sel.value;
  const goals = (c.goals ?? []).filter((g) => g.months >= 12);
  sel.innerHTML = `<option value="">${esc(t('tnGoalNone'))}</option>` + goals.map((g) => `<option value="${g.months}">${esc(g.name)} · ${esc(t('tnIn', { y: Math.round(g.months / 12) }))}</option>`).join('');
  sel.value = goals.some((g) => String(g.months) === keep) ? keep : '';
  const amount = Math.max(0, parseFloat(($('tnAmt') as HTMLInputElement).value) || 0);
  const years = Math.min(50, Math.max(1, Math.round(parseFloat(($('tnYrs') as HTMLInputElement).value) || 10)));
  const cg = c.cgTax ?? 0.25, inc = c.incomeTax ?? 0.47;
  const r = placeMoney(c.holdings, { amount, monthly: placeMonthly, years, factor: c.factor, cgTax: cg, incomeTax: inc });
  if (!r.length || !amount) {
    $('tnRes').innerHTML = `<p class="dnote">${esc(t(r.length ? 'tnZero' : 'tnNone'))}</p>`;
    return;
  }
  const best = r[0];
  const paid = best.paidIn;
  const flag = (h: Holding) => h.type === 'Investment fund' ? t('tnfInv') : h.type === 'Brokerage' ? t('tnfBrk') : h.type === 'Savings plan' ? t('tnfPol') : '';
  $('tnRes').innerHTML = `<div class="tnwin">🏆 ${esc(t('tnWin', { n: shortName(best.h), v: ils(best.afterTax).replace(/[⁦⁩]/g, ''), y: years, d: ils(best.afterTax - (r[1]?.afterTax ?? best.afterTax)).replace(/[⁦⁩]/g, ''), p: ils(paid).replace(/[⁦⁩]/g, '') }))}</div>`
    + `<div class="fctw"><table class="fctbl tftbl tntbl"><colgroup><col><col class="tfcol2"><col class="tfcol3"></colgroup><thead><tr><th>${esc(t('tfH'))}</th><th>${esc(t('tnGross', { y: years }))}</th><th>${esc(t('tnKeep'))}</th></tr></thead><tbody>`
    + r.map((x, i) => `<tr${i === 0 ? ' class="me"' : ''}><td><b>${i === 0 ? '🏆 ' : ''}${esc(shortName(x.h))}</b><span class="lbl">${esc(kindText(kindsOf(x.h)))} · ${esc(t('tnR', { r: pct(x.net) }))}${x.depositFeePct ? ' · ' + esc(t('tnDf', { f: pct(x.depositFeePct) })) : ''}</span><span class="lbl">${esc(flag(x.h))}</span></td>`
      + `<td><bdi>${ils(x.gross)}</bdi><span class="lbl">${x.tax ? esc(t('tnTax', { v: ils(x.tax).replace(/[⁦⁩]/g, '') })) : esc(t('tnNoTax'))}</span></td>`
      + `<td><bdi>${ils(x.afterTax)}</bdi>${i ? `<span class="lbl"><bdi>−${ils(best.afterTax - x.afterTax)}</bdi></span>` : ''}</td></tr>`).join('')
    + `</tbody></table></div>`;
  $('tnNote').textContent = t('tnNote', { s: c.scenario, f: +c.factor.toFixed(3), cg: Math.round(cg * 100) });
}

/** Wires the window and its tools once. */
export function initTools(): void {
  const dlg = $<HTMLDialogElement>('toolsDlg');
  $('toolsBtn').addEventListener('click', () => {
    dlg.showModal();
    dlg.querySelector('.fcbody')!.scrollTop = 0;
    draw();
  });
  $('toolsX').addEventListener('click', () => dlg.close());
  dlg.addEventListener('click', (e) => {
    if (e.target === dlg) dlg.close();
  });
  $('tProj').addEventListener('toggle', draw);
  $('tFees').addEventListener('toggle', draw);
  $('tFind').addEventListener('toggle', draw);
  $('tPlace').addEventListener('toggle', draw);
  $('tnHow').addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-h]');
    if (!b) return;
    placeMonthly = b.dataset.h === 'monthly';
    drawPlace();
  });
  ['tnAmt', 'tnYrs'].forEach((id) => $(id).addEventListener('input', () => {
    if (id === 'tnYrs') ($('tnGoal') as HTMLSelectElement).value = '';
    drawPlace();
  }));
  $('tnGoal').addEventListener('change', () => {
    const v = ($('tnGoal') as HTMLSelectElement).value;
    if (v) ($('tnYrs') as HTMLInputElement).value = String(Math.max(1, Math.round(+v / 12)));
    drawPlace();
  });
  $('tpNorm').addEventListener('click', () => { normalize = true; drawProj(); });
  $('tpMeth').addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-m]');
    if (!b) return;
    method = b.dataset.m as Method;
    drawProj();
  });
  $('tpBasis').addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-b]');
    if (!b || b.disabled) return;
    basis = b.dataset.b as Basis;
    drawProj();
  });
  $('tpAbs').addEventListener('click', () => { normalize = false; drawProj(); });
  $('tpYrs').addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-y]');
    if (!b) return;
    years = +b.dataset.y!;
    drawProj();
  });
  $('tpList').addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('.tpi');
    if (!b) return;
    const k = b.dataset.k!;
    if (hidden.has(k)) hidden.delete(k);
    else hidden.add(k);
    drawProj();
  });
  // All and Funds leave out lines at 0% (cash, stock grants): those are switched on by hand only.
  $('tpAll').addEventListener('click', () => {
    hidden.clear();
    for (const l of lines) if (zero(l)) hidden.add(l.key);
    drawProj();
  });
  $('tpFunds').addEventListener('click', () => {
    hidden.clear();
    for (const l of lines) if (!l.fund || zero(l)) hidden.add(l.key);
    drawProj();
  });
  $('tpNoneB').addEventListener('click', () => { for (const l of lines) hidden.add(l.key); drawProj(); });
  const c = $('tpChart');
  c.addEventListener('mousemove', hover);
  c.addEventListener('touchstart', hover, { passive: true });
  c.addEventListener('touchmove', hover, { passive: true });
  const leave = () => {
    $('tpTip').hidden = true;
    c.querySelector('#tpCross')?.setAttribute('visibility', 'hidden');
  };
  c.addEventListener('mouseleave', leave);
  c.addEventListener('touchend', leave);
}
