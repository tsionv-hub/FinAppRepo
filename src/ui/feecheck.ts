// Fees vs return panel (SPEC v1.34): pick two of your holdings (or type your own numbers),
// then see whether the pricier one is worth its fee. Nothing here is written to the sheet.

import type { Holding, PensionFund } from '../model/types';
import { compareFees, extraFeeCost, type FeeCompare } from '../model/feecheck';
import { t } from './i18n';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const inp = (id: string) => $<HTMLInputElement>(id);
const ils = (v: number) => '⁦₪' + Math.round(v).toLocaleString('en-US') + '⁩';
const pct = (v: number, d = 2) => (Math.round(v * 10 ** d) / 10 ** d).toFixed(d).replace(/\.?0+$/, '').replace(/^-0$/, '0') + '%';
const esc = (s: string) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** A holding or pension fund the comparison can start from. */
interface Choice {
  key: string;
  label: string;
  amount: number;
  ret: number;
  fee: number;
}

let choices: Choice[] = [];
let started = false;
let last: FeeCompare | null = null;

function buildChoices(holdings: Holding[], pension: PensionFund[]): Choice[] {
  const out: Choice[] = [];
  holdings.forEach((h, i) => {
    // Cash and the app's own reinvestment line have no fee or return to compare.
    if (h.synthetic || h.type === 'Cash' || !(h.value > 0)) return;
    out.push({ key: 'h:' + (h.id || i), label: h.name, amount: h.value, ret: h.ret, fee: h.feePct ?? 0 });
  });
  pension.forEach((p, i) => {
    if (!(p.balance > 0)) return;
    out.push({ key: 'p:' + i, label: p.name, amount: p.balance, ret: p.returnPct, fee: p.accumulationFeePct });
  });
  return out;
}

function fillSelect(id: string, keep: string): void {
  const s = $<HTMLSelectElement>(id);
  s.innerHTML = choices.map((c) => `<option value="${esc(c.key)}">${esc(c.label)} · ${pct(c.fee)}</option>`).join('')
    + `<option value="custom">${esc(t('fcCustom'))}</option>`;
  s.value = choices.some((c) => c.key === keep) || keep === 'custom' ? keep : 'custom';
}

/** Copies a picked holding's figures into that side's fields (and the amount, for A). */
function pick(side: 'A' | 'B'): void {
  const key = $<HTMLSelectElement>('fc' + side).value;
  const c = choices.find((x) => x.key === key);
  if (!c) return;
  inp('fcR' + side).value = String(Math.round(c.ret * 100) / 100);
  inp('fcF' + side).value = String(Math.round(c.fee * 100) / 100);
  if (side === 'A' || $<HTMLSelectElement>('fcA').value === 'custom') inp('fcAmt').value = String(Math.round(c.amount));
}

/** Called after every render of the main screen: keeps the user's picks and edits, refreshes the lists. */
export function renderFeeCheck(holdings: Holding[], pension: PensionFund[]): void {
  choices = buildChoices(holdings, pension);
  const prevA = $<HTMLSelectElement>('fcA').value;
  const prevB = $<HTMLSelectElement>('fcB').value;
  if (!started && choices.length) {
    // Start with the cheapest and the priciest holding, so the first view already answers something.
    const byFee = [...choices].sort((a, b) => a.fee - b.fee);
    fillSelect('fcA', byFee[0].key);
    fillSelect('fcB', byFee[byFee.length - 1].key);
    pick('A');
    pick('B');
    started = true;
  } else {
    fillSelect('fcA', prevA || 'custom');
    fillSelect('fcB', prevB || 'custom');
  }
  update();
}

const num = (id: string, def = 0) => {
  const v = parseFloat(inp(id).value);
  return Number.isFinite(v) ? v : def;
};

function update(): void {
  const amount = Math.max(0, num('fcAmt'));
  const monthly = Math.max(0, num('fcDep'));
  const years = Math.min(50, Math.max(1, Math.round(num('fcYrs', 20))));
  const c = compareFees(amount, monthly, years, { ret: num('fcRA'), fee: num('fcFA') }, { ret: num('fcRB'), fee: num('fcFB') });
  last = c;
  $('fcNetA').textContent = pct(c.netA);
  $('fcNetB').textContent = pct(c.netB);
  const close = Math.abs(c.netB - c.netA) < 0.005;
  $('fcVerdict').innerHTML = close
    ? esc(t('fcTie', { v: ils(c.a[years]) }))
    : c.netB > c.netA
      ? `<span class="ok">${esc(t('fcWorth'))}</span> ${esc(t('fcWorthN', { y: years, v: ils(c.diff), x: pct(c.extraRet) }))}`
      : `<span class="bad">${esc(t('fcNot'))}</span> ${esc(t('fcNotN', { y: years, v: ils(-c.diff), x: pct(c.extraRet), f: pct(c.extraFee) }))}`;
  $('fcRule').innerHTML = c.extraFee > 0
    ? t('fcRule', { f: `<b>${pct(c.extraFee)}</b>`, n: `<b>${pct(c.breakEven)}</b>`, a: pct(num('fcRA')), e: `<b>${pct(num('fcRB'))}</b>` })
    : c.extraFee < 0 ? t('fcRuleCheap', { f: `<b>${pct(-c.extraFee)}</b>` }) : esc(t('fcRuleSame'));
  $('fcTA').textContent = ils(c.a[years]);
  $('fcTB').textContent = ils(c.b[years]);
  $('fcTAk').textContent = t('fcAfter', { s: 'A', y: years });
  $('fcTBk').textContent = t('fcAfter', { s: 'B', y: years });
  const d = $('fcTD');
  d.textContent = (c.diff >= 0 ? 'B +' : 'A +') + ils(Math.abs(c.diff));
  d.className = 'v ' + (c.diff >= 0 ? 'ok' : 'bad');
  $('fcC1').innerHTML = growthSvg(c);
  $('fcC2').innerHTML = mapSvg(c.extraFee, c.extraRet);
  costTable(amount, monthly, c.netA);
}

// ---------- charts ----------

const niceMax = (v: number) => {
  const p = Math.pow(10, Math.floor(Math.log10(v || 1)));
  const m = v / p;
  return [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find((s) => m <= s)! * p;
};
const short = (v: number) => (v >= 1e6 ? '₪' + (v / 1e6).toFixed(v >= 1e7 ? 0 : 1) + 'M' : v >= 1e3 ? '₪' + Math.round(v / 1e3) + 'K' : '₪' + Math.round(v));
// Drawn at about phone width, so 11px labels stay about 11px on screen.
const G = { W: 380, H: 210, l: 46, r: 10, t: 10, b: 24 };

function growthSvg(c: FeeCompare): string {
  const { W, H, l, r, t: top, b } = G;
  const yrs = c.years;
  const mx = niceMax(Math.max(...c.a, ...c.b) * 1.02);
  const X = (i: number) => l + (i / yrs) * (W - l - r);
  const Y = (v: number) => top + (1 - v / mx) * (H - top - b);
  let s = '';
  for (let k = 0; k <= 4; k++) {
    const v = (mx * k) / 4;
    s += `<line x1="${l}" x2="${W - r}" y1="${Y(v)}" y2="${Y(v)}" stroke="var(--ln)"/><text x="${l - 8}" y="${Y(v) + 4}" text-anchor="end">${short(v)}</text>`;
  }
  const step = yrs <= 8 ? 1 : yrs <= 25 ? 5 : 10;
  for (let i = 0; i <= yrs; i += step) s += `<text x="${X(i)}" y="${H - 6}" text-anchor="middle">${i === 0 ? esc(t('fcToday')) : t('fcY', { y: i })}</text>`;
  const top2 = c.a.map((v, i) => `${X(i).toFixed(1)} ${Y(Math.max(v, c.b[i])).toFixed(1)}`);
  const bot2 = c.a.map((v, i) => `${X(i).toFixed(1)} ${Y(Math.min(v, c.b[i])).toFixed(1)}`).reverse();
  s += `<path d="M${top2.concat(bot2).join('L')}Z" fill="var(--tx)" opacity=".07"/>`;
  const line = (P: number[], col: string) => `<path d="${P.map((v, i) => (i ? 'L' : 'M') + X(i).toFixed(1) + ' ' + Y(v).toFixed(1)).join('')}" fill="none" stroke="${col}" stroke-width="2.5" stroke-linejoin="round"/>`;
  s += line(c.a, 'var(--c1)') + line(c.b, 'var(--c2)');
  s += `<circle cx="${X(yrs)}" cy="${Y(c.a[yrs])}" r="4.5" fill="var(--c1)" stroke="var(--card)" stroke-width="2"/><circle cx="${X(yrs)}" cy="${Y(c.b[yrs])}" r="4.5" fill="var(--c2)" stroke="var(--card)" stroke-width="2"/>`;
  s += `<line id="fcCross" x1="0" x2="0" y1="${top}" y2="${H - b}" stroke="var(--mu)" stroke-dasharray="3 3" visibility="hidden"/>`;
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(t('fcGrowT'))}">${s}</svg>`;
}

function hover(ev: MouseEvent | TouchEvent): void {
  if (!last) return;
  const svg = $('fcC1').querySelector('svg');
  if (!svg) return;
  const box = svg.getBoundingClientRect();
  const cx = (('touches' in ev ? ev.touches[0].clientX : ev.clientX) - box.left) * (G.W / box.width);
  const i = Math.max(0, Math.min(last.years, Math.round(((cx - G.l) / (G.W - G.l - G.r)) * last.years)));
  const x = G.l + (i / last.years) * (G.W - G.l - G.r);
  const cross = svg.querySelector('#fcCross');
  cross?.setAttribute('x1', String(x));
  cross?.setAttribute('x2', String(x));
  cross?.setAttribute('visibility', 'visible');
  const a = last.a[i], b = last.b[i];
  const tip = $('fcTip');
  tip.innerHTML = `${i === 0 ? esc(t('fcToday')) : esc(t('fcYear', { y: i }))}<br><i class="sw c1"></i> A <b>${ils(a)}</b><br><i class="sw c2"></i> B <b>${ils(b)}</b><br>${esc(t('fcGap'))} <b>${ils(Math.abs(b - a))}</b>`;
  tip.hidden = false;
  const px = (x / G.W) * box.width;
  const rtl = document.documentElement.dir === 'rtl';
  tip.style.left = Math.min(Math.max(0, rtl ? px - tip.offsetWidth - 12 : px + 12), box.width - tip.offsetWidth) + 'px';
}

function mapSvg(xf: number, xr: number): string {
  const W = 380, H = 250, l = 60, r = 16, top = 10, b = 36;
  const fmax = Math.max(1.5, Math.ceil((Math.abs(xf) + 0.25) * 2) / 2);
  const rmin = -0.5, rmax = Math.max(fmax, Math.ceil((xr + 0.25) * 2) / 2);
  const X = (v: number) => l + (v / fmax) * (W - l - r);
  const Y = (v: number) => top + (1 - (v - rmin) / (rmax - rmin)) * (H - top - b);
  const x0 = X(0), x1 = X(fmax), yTop = Y(rmax), yBot = Y(rmin), yEnd = Y(Math.min(fmax, rmax));
  let s = `<path d="M${x0} ${yTop}L${x1} ${yTop}L${x1} ${yEnd}L${x0} ${Y(0)}Z" fill="var(--c2)" opacity=".1"/>`
    + `<path d="M${x0} ${Y(0)}L${x1} ${yEnd}L${x1} ${yBot}L${x0} ${yBot}Z" fill="var(--c1)" opacity=".1"/>`;
  for (let k = 0; k <= fmax + 1e-9; k += 0.25) {
    s += `<line x1="${X(k)}" x2="${X(k)}" y1="${yTop}" y2="${yBot}" stroke="var(--ln)"/>`;
    if (Math.abs(k * 2 - Math.round(k * 2)) < 1e-9) s += `<text x="${X(k)}" y="${H - 18}" text-anchor="middle">${pct(k)}</text>`;
  }
  for (let k = rmin; k <= rmax + 1e-9; k += 0.5) {
    s += `<line x1="${x0}" x2="${x1}" y1="${Y(k)}" y2="${Y(k)}" stroke="${Math.abs(k) < 1e-9 ? 'var(--mu)' : 'var(--ln)'}"/><text x="${x0 - 8}" y="${Y(k) + 4}" text-anchor="end">${k > 0 ? '+' : ''}${pct(k)}</text>`;
  }
  const lb = Math.min(fmax, rmax) * 0.78;
  s += `<line x1="${X(0)}" y1="${Y(0)}" x2="${X(Math.min(fmax, rmax))}" y2="${yEnd}" stroke="var(--tx)" stroke-width="2"/>`
    + `<text x="${X(lb) - 8}" y="${Y(lb) - 12}" text-anchor="end" class="fcStrong">${esc(t('fcBE'))}</text>`
    + `<text x="${x0 + 10}" y="${yTop + 18}" class="fcStrong">${esc(t('fcBwins'))}</text>`
    + `<text x="${x1 - 10}" y="${yBot - 10}" text-anchor="end" class="fcStrong">${esc(t('fcAwins'))}</text>`
    + `<text x="${(x0 + x1) / 2}" y="${H - 2}" text-anchor="middle">${esc(t('fcXax'))}</text>`
    + `<text x="9" y="${(yTop + yBot) / 2}" text-anchor="middle" transform="rotate(-90 9 ${(yTop + yBot) / 2})">${esc(t('fcYax'))}</text>`;
  if (xf >= 0 && xf <= fmax) {
    const cy = Y(Math.max(rmin, Math.min(rmax, xr)));
    s += `<circle cx="${X(xf)}" cy="${cy}" r="7" fill="${xr > xf ? 'var(--ok)' : 'var(--bad)'}" stroke="var(--card)" stroke-width="2.5"/><text x="${X(xf) + 12}" y="${cy + 4}" class="fcStrong">${esc(t('fcYou'))}</text>`;
  }
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(t('fcMapT'))}">${s}</svg>`;
}

function costTable(amount: number, monthly: number, netA: number): void {
  const extras = [0.1, 0.25, 0.5, 0.75, 1];
  const hs = [10, 20, 30];
  const rows = extraFeeCost(amount, monthly, netA, extras, hs);
  $('fcTbl').innerHTML = `<thead><tr><th>${esc(t('fcExtra'))}</th>${hs.map((y) => `<th>${esc(t('fcAfterY', { y }))}</th>`).join('')}</tr></thead><tbody>`
    + rows.map((r, i) => `<tr><td>+${pct(extras[i])}</td>${r.map((v) => `<td>−${ils(v)}</td>`).join('')}</tr>`).join('') + '</tbody>';
  $('fcTblN').textContent = t('fcTblN', { a: ils(amount), n: pct(netA) });
}

/** Wires the panel's controls once. */
export function initFeeCheck(): void {
  (['A', 'B'] as const).forEach((s) =>
    $('fc' + s).addEventListener('change', () => {
      pick(s);
      update();
    }),
  );
  ['fcAmt', 'fcDep', 'fcYrs', 'fcRA', 'fcFA', 'fcRB', 'fcFB'].forEach((id) =>
    // The picked holding is only a starting point: edits keep it selected.
    inp(id).addEventListener('input', update),
  );
  const c1 = $('fcC1');
  c1.addEventListener('mousemove', hover);
  c1.addEventListener('touchmove', hover, { passive: true });
  const leave = () => {
    $('fcTip').hidden = true;
    c1.querySelector('#fcCross')?.setAttribute('visibility', 'hidden');
  };
  c1.addEventListener('mouseleave', leave);
  c1.addEventListener('touchend', leave);
}
