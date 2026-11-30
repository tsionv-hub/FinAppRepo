// Supporting tools window (SPEC v1.37): a full-screen window opened from the 🧰 button at the end of
// the main screen. Each tool is a panel in it; new tools go here, not on the main screen.
// Tools: ⚖️ Fees vs return (src/ui/feecheck.ts), 📈 Holdings side by side, 🏷️ Fees per holding.

import { netReturn, shortName, type Holding, type PensionFund } from '../model';
import { t } from './i18n';
import { costTotal } from '../official/gov';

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
}

// ---------- 📈 Holdings side by side ----------

/** One line: a holding or pension fund growing at its own net return, nothing added or taken out. */
interface Line {
  key: string;
  name: string;
  kind: string;
  start: number;
  /** Net yearly return used, %. */
  net: number;
  fund: boolean;
}

/** Holdings that are hidden in the chart (by key); remembered while the app runs. */
const hidden = new Set<string>();
let hiddenInit = false;
let normalize = false;
let years = 20;
let lines: Line[] = [];
let series: number[][] = [];

const FUND_TYPES = ['Study fund', 'Investment fund', 'Savings plan', 'Brokerage'];

function buildLines(c: Ctx): Line[] {
  const out: Line[] = [];
  c.holdings.forEach((h, i) => {
    if (h.synthetic || !(h.value > 0)) return;
    out.push({ key: 'h:' + (h.id || i), name: shortName(h), kind: h.type, start: h.value, net: netReturn(h, c.factor), fund: FUND_TYPES.includes(h.type) });
  });
  c.pension.forEach((p, i) => {
    if (!(p.balance > 0)) return;
    out.push({ key: 'p:' + i, name: p.name, kind: 'Pension', start: p.balance, net: p.returnPct - p.accumulationFeePct, fund: true });
  });
  return out;
}

/** Colour slot and dash per line: 8 colours, then the same colours dashed, then dotted. */
const style = (i: number) => ({ c: 'var(--c' + ((i % 8) + 1) + ')', dash: i < 8 ? '' : i < 16 ? '6 4' : '2 3' });

function drawProj(): void {
  if (!ctx) return;
  lines = buildLines(ctx);
  if (!hiddenInit) {
    // Start with the funds; cash and stocks can be switched on.
    for (const l of lines) if (!l.fund) hidden.add(l.key);
    hiddenInit = true;
  }
  const infl = ctx.inflation;
  series = lines.map((l) => {
    const s0 = normalize ? 100000 : l.start;
    const out: number[] = [];
    for (let y = 0; y <= years; y++) out.push((s0 * Math.pow(1 + l.net / 100, y)) / (infl ? Math.pow(1 + infl, y) : 1));
    return out;
  });
  $('tpNorm').setAttribute('aria-pressed', String(normalize));
  $('tpAbs').setAttribute('aria-pressed', String(!normalize));
  document.querySelectorAll<HTMLButtonElement>('#tpYrs button').forEach((b) => b.setAttribute('aria-pressed', String(+b.dataset.y! === years)));
  $('tpChart').innerHTML = chartSvg();
  // The list doubles as the legend: sorted by the end value, tap to show or hide.
  const order = lines.map((_, i) => i).sort((a, b) => series[b][years] - series[a][years]);
  $('tpList').innerHTML = order.map((i) => {
    const l = lines[i], st = style(i), off = hidden.has(l.key);
    return `<button type="button" class="tpi${off ? ' off' : ''}" data-k="${esc(l.key)}" aria-pressed="${!off}">`
      + `<svg width="22" height="10" aria-hidden="true"><line x1="1" x2="21" y1="5" y2="5" stroke="${st.c}" stroke-width="3" stroke-dasharray="${st.dash}"/></svg>`
      + `<span class="tpn">${esc(l.name)}</span><span class="tpr">${pct(l.net)}</span><b>${short(series[i][years])}</b></button>`;
  }).join('');
  const shown = lines.filter((l) => !hidden.has(l.key)).length;
  $('tpCount').textContent = t('tpShown', { n: shown, m: lines.length });
  $('tpNote').textContent = t(normalize ? 'tpNoteN' : 'tpNoteA', { s: ctx.scenario }) + (infl ? ' ' + t('tpReal') : '');
}

const G = { W: 380, H: 230, l: 44, r: 10, t: 10, b: 24 };

function chartSvg(): string {
  const { W, H, l, r, t: top, b } = G;
  const vis = lines.map((_, i) => i).filter((i) => !hidden.has(lines[i].key));
  if (!vis.length) return `<p class="dnote">${esc(t('tpNone'))}</p>`;
  const mxv = Math.max(...vis.map((i) => Math.max(...series[i])));
  const p = Math.pow(10, Math.floor(Math.log10(mxv || 1)));
  const mx = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find((s) => mxv / p <= s)! * p;
  const X = (y: number) => l + (y / years) * (W - l - r);
  const Y = (v: number) => top + (1 - v / mx) * (H - top - b);
  let s = '';
  for (let k = 0; k <= 4; k++) {
    const v = (mx * k) / 4;
    s += `<line x1="${l}" x2="${W - r}" y1="${Y(v)}" y2="${Y(v)}" stroke="var(--ln)"/><text x="${l - 6}" y="${Y(v) + 4}" text-anchor="end">${short(v)}</text>`;
  }
  const step = years <= 10 ? 2 : years <= 20 ? 5 : 10;
  for (let y = 0; y <= years; y += step) s += `<text x="${X(y)}" y="${H - 6}" text-anchor="${y === 0 ? 'start' : y === years ? 'end' : 'middle'}">${y === 0 ? esc(t('fcToday')) : t('fcY', { y })}</text>`;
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
  const y = Math.max(0, Math.min(years, Math.round(((cx - G.l) / (G.W - G.l - G.r)) * years)));
  const x = G.l + (y / years) * (G.W - G.l - G.r);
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
  $('tfTbl').innerHTML = `<thead><tr><th>${esc(t('tfH'))}</th><th>${esc(t('tfBal'))}</th><th>${esc(t('tfDep'))}</th><th>${esc(t('tfIls'))}</th></tr></thead><tbody>`
    + rows.map((r) => `<tr><td><b>${esc(r.name)}</b><span class="lbl">${ils(r.value)}${r.cost != null ? ' · ' + esc(t('tfCost', { c: pct(r.cost) })) : ''}</span></td>`
      + `<td class="fee${lvl(r.bal)}"><bdi>${pct(r.bal)}</bdi></td><td><bdi>${pct(r.dep)}</bdi></td><td><bdi>${ils(r.ils)}</bdi></td></tr>`).join('')
    + `</tbody><tfoot><tr><td>${esc(t('tfSum', { n: rows.length }))}<span class="lbl">${ils(val)}</span></td><td><bdi>${pct(avg)}</bdi></td><td></td><td><bdi>${ils(tot)}</bdi></td></tr></tfoot>`;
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
  $('tpNorm').addEventListener('click', () => { normalize = true; drawProj(); });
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
  $('tpAll').addEventListener('click', () => { hidden.clear(); drawProj(); });
  $('tpFunds').addEventListener('click', () => {
    hidden.clear();
    for (const l of lines) if (!l.fund) hidden.add(l.key);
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
