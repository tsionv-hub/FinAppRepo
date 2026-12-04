// Main screen: loads the sheet, keeps what-if values from the inputs, renders
// every panel. Ported from the prototype's render(), freeMoney(), tmView(),
// pensionView() and the save functions.

import {
  buildParams, freeAt, freeCurve, freeMoney, goalOrder, monthAt, projectPension, resolveGoals, retirementYear,
  simulate, startFromDate, stepOf, taxOf, today, type FreeMoney, type Goal, type Params, type Scenario, type SimResult,
  type GoalResult, type Holding, type Loan, type Slot, type Snapshot, type StartMonth, type WhatIf, loanMonths, netReturn,
  impliedReturn, returnBadge, officialBest, type ReturnBadge, type PensionFund, type Deposit, GROUPS, type Grant, shortName, exposure, included, type Split, DEFAULT_FUND_RET, goalStep,
} from '../model';
import { SheetsClient, SheetsError } from '../sheets/api';
import { appendGoals, fromRows, loadSheet, MissingColumnError, saveDeposit, saveGrant, saveValue, saveReserve, saveRetirement, type LoadResult, type SheetData } from '../sheets/data';
import { exampleOfficialRecords, examplePeerRecords, exampleRows } from '../example';
import { initFeeCheck, renderFeeCheck } from './feecheck';
import { initTools, renderTools } from './tools';
import { autoBackup, backupAfterImport, initBackups, showLastLine } from './backups';
import { showQuotes, startQuotes, stopQuotes } from './live';
import { quotes } from '../sheets/live';
import { eggsAllowed, runEggs, showEggs } from './eggs';
import { fetchPeers, peersFrom } from '../official/peers';
import { HISTORY_COLS, HISTORY_TAB, pastPoints, sameDay, shouldLog, writeHistory } from '../sheets/history';
import { planImport, applyProposals, type ImportPlan, type Proposal } from '../import/proposals';
import { parseDelta, type DeltaProduct } from '../import/delta';
import { draftOf, planGoals, saveGoalsReview, changedFields, type GoalDraft } from '../sheets/goals';
import { addHolding, defaultTax, formulaKeys, HOLDING_FIELDS, HOLDING_TYPES, removeHolding, saveHolding, type Field } from '../sheets/edit';
import { applyOfficial, bestSource, costParts, costTotal, fetchOfficial, fundIds, key as offKey, latest, lookupHoldings, lookupPension, dbFor } from '../official/gov';
import type { Official, RetPart } from '../model/types';
import type { Rows } from '../model/parse';
import type { Checklist } from '../sheets/validate';
import { AuthError } from '../sheets/auth';
import { get, isChecked, KEYS, markChecked, nickOf, remove, saveSheet, set } from '../storage';
import { chartSvg } from './chart';
import { docsUrl, handoverText, repoUrl } from '../docs';
import handoverMd from '../../HANDOVER.md?raw';
import type { AiSnapshot } from '../ai/context';
import guideEn from '../../docs/MANUAL.md?raw';
import guideHe from '../../docs/MANUAL.he.md?raw';
import { getLang, goalName, locale, setLang, t, ty, type Lang } from './i18n';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const inp = (id: string) => $<HTMLInputElement>(id);
const N = (id: string) => parseFloat(inp(id).value) || 0;
const f = (v: number) => '⁦₪' + Math.round(v).toLocaleString('en-US') + '⁩';
const esc = (s: string) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export interface AppDeps {
  client: () => SheetsClient | null;
  /** Called when Google says the token is no longer valid. */
  onAuthError: () => void;
  /** Shows the sheet checklist (first run, or something required is missing). */
  onCheck: (c: Checklist, canOpen: boolean) => void;
  /** Shows the main screen. */
  onReady: () => void;
  /** True while exploring the built-in example (no Google calls, no saves). */
  demo: () => boolean;
  /** Backups (v1.43): sign in again asking for Drive too; save a new sheet to the phone's list and open it. */
  connectDrive: () => Promise<void>;
  openSheet: (id: string, nick: string) => void;
}

let deps: AppDeps;
let start: StartMonth;
let data: SheetData | null = null;
let pending: Goal[] = [];
let listed: Goal[] = [];
let cache: { key: string; snaps: Snapshot[]; r: SimResult; free: [number, number][] | null; fm: FreeMoney; p: Params; goals: Goal[] } | null = null;
let pensionBalances: number[][] = [];
/** What each tappable row stands for, so a tap can open its details. */
let holdRows: Slot[] = [];
let goalRows: Goal[] = [];
let curK = 0;
/** Share of the retirement allowance the pension covers (for the retirement panel). */
let lastCoverage: number | null = null;
/** Last pension projection shown (for the AI's summary). */
let lastPension: { total: number; monthlyPreTax: number; monthlyAfterTax: number } | null = null;

const pill = (ok: boolean, text: string) => `<span class="pill ${ok ? 'ok' : 'bad'}">${text}</span>`;

// ---------- messages ----------

export function showMsg(text: string | null): void {
  // Anything but the loading line (an error, say) replaces the loading card.
  const wl = document.getElementById('wl');
  if (text && wl && !wl.hidden) {
    if (text === t('loading') || text.endsWith(t('loadingIn'))) return;
    wl.hidden = true;
  }
  const m = $('msg');
  m.hidden = !text;
  m.textContent = text ?? '';
}

export function errorText(e: unknown): string {
  if (e instanceof AuthError) return t('ePopup', { c: e.code });
  if (e instanceof MissingColumnError) return t('eCol', { c: e.columns.join(', '), t: e.tab });
  if (e instanceof SheetsError) {
    if (e.code === 'ratelimit') return t('eRate');
    if (/not supported for this document/i.test(e.message)) return t('eXlsx');
    if (e.code === 'auth') return t('eAuth');
    if (e.code === 'forbidden') return t('eForb');
    if (e.code === 'notfound') return t('eNF');
    if (e.code === 'network') return t('eNet', { c: navigator.onLine ? 'network' : 'offline' });
    return t('eNet', { c: e.status ? `${e.status} ${e.message}` : e.message });
  }
  return t('eNet', { c: String((e as Error)?.message ?? e) });
}

// ---------- language ----------

export function applyLang(l?: Lang): void {
  if (l) setLang(l);
  const lang = getLang();
  document.documentElement.lang = lang;
  document.documentElement.dir = lang === 'he' ? 'rtl' : 'ltr';
  document.title = t('title') + (__APP_CHANNEL__ === 'beta' ? ' β' : '');
  $('lb').textContent = lang === 'he' ? 'English' : 'עברית';
  document.querySelectorAll<HTMLElement>('[data-t]').forEach((e) => (e.textContent = t(e.dataset.t as never)));
  document.querySelectorAll<HTMLInputElement>('[data-p]').forEach((e) => (e.placeholder = t(e.dataset.p as never)));
  const ms = $<HTMLSelectElement>('gmo');
  const cur = ms.value || '1';
  ms.innerHTML = '';
  for (let i = 1; i <= 12; i++) {
    const o = document.createElement('option');
    o.value = String(i);
    o.textContent = new Date(2026, i - 1, 1).toLocaleDateString(locale(), { month: 'long' });
    ms.appendChild(o);
  }
  ms.value = cur;
  $('gm').textContent = '';
  updatedLine();
  if (data) render();
}

function updatedLine(): void {
  $('upd').textContent = data
    ? t('read') + ' ' + new Date(data.fetchedAt).toLocaleString(locale(), { dateStyle: 'medium', timeStyle: 'short' }) + ' · USD ' + data.settings.usd.toFixed(3)
    : '';
}

// ---------- loading ----------

function fillInputs(d: SheetData): void {
  const s = d.settings;
  const set = (id: string, v: number | null) => (inp(id).value = v == null ? '' : String(v));
  set('ms', s.monthlySaving);
  set('fc', s.yearlyFreeCash);
  set('gr', s.yearlyGrantUSD);
  set('ir', s.inflationRatePct);
  set('cg', s.capitalGainsTaxPct);
  set('it', s.incomeTaxPct);
  // Inflation is on by default (SPEC 12.18); turning it off asks first.
  setInflation(true, false);
  set('ra', s.retirementAge);
  set('al', s.retirementAllowance);
  set('rd', d.goals.reserve);
  set('pg', s.pensionDepositGrowthPct);
  set('pt', s.pensionCreditPoints);
  set('po', s.oldAgeAllowance);
}

export async function load(): Promise<void> {
  const demo = deps.demo();
  const c = deps.client();
  if (!c && !demo) return;
  // Coming from the sign-in screen: say clearly that sign-in worked and only the sheet is loading.
  showMsg(!demo && $('app').hidden ? '✅ ' + t('loadingIn') : t('loading'));
  start = startFromDate(new Date());
  try {
    let res: LoadResult;
    if (demo) {
      const rows = exampleRows();
      res = fromRows('Example', Object.keys(rows), rows, start);
    } else res = await loadSheet(c!, start);
    // The loading card: the sheet is read, now the plan is being built.
    const s2 = document.getElementById('wl2'), s3 = document.getElementById('wl3');
    if (s2 && s3) {
      s2.className = 'done';
      s3.className = 'now';
    }
    showMsg(null);
    $('reload').hidden = false;
    if (!res.data) {
      deps.onCheck(res.check, false);
      return;
    }
    data = res.data;
    if (demo) exampleOfficial(data);
    else officialFor(data);
    fillInputs(data);
    cache = null;
    updatedLine();
    // A sheet without a nickname (set up before nicknames existed) is named after its title.
    if (!demo && c && !nickOf(c.id)) saveSheet(c.id, res.title);
    if (!demo && c && !isChecked(c.id)) deps.onCheck(res.check, true);
    else showApp();
  } catch (e) {
    if (e instanceof SheetsError && e.code === 'auth') {
      deps.onAuthError();
      return;
    }
    showMsg(errorText(e));
    $('reload').hidden = false;
  }
}

// ---------- official fund data (data.gov.il) ----------

/** Kept in memory for this visit only (never stored on the phone). */
let official: { ids: string; map: Map<string, Official> } | null = null;
let officialState: 'none' | 'loading' | 'ok' | 'error' = 'none';

const officialIds = (d: SheetData) => [
  ...lookupHoldings(d.holdings).map((h) => dbFor(h) + ':' + fundIds(h.info!.fundNumber).join('+')),
  ...lookupPension(d.pension).map((p) => 'pensia:' + fundIds(p.fundNumber!).join('+')),
].sort().join(',');

/** Example mode: made-up official figures, nothing fetched. */
function exampleOfficial(d: SheetData): void {
  const map = new Map<string, Official>();
  for (const { db, records } of exampleOfficialRecords(new Date())) for (const [id, o] of latest(db, records)) map.set(offKey(db, id), o);
  applyOfficial(d.holdings, map, d.pension);
  officialState = 'ok';
}

/** Uses official returns for holdings with a fund number: at once if already fetched, else after fetching. */
function officialFor(d: SheetData): void {
  const ids = officialIds(d);
  if (!ids) {
    officialState = 'none';
    return;
  }
  if (official?.ids === ids) {
    applyOfficial(d.holdings, official.map, d.pension);
    officialState = 'ok';
    return;
  }
  officialState = 'loading';
  fetchOfficial(d.holdings, fetch, d.pension)
    .then((map) => {
      official = { ids, map };
      officialState = 'ok';
      if (data !== d) return;
      applyOfficial(d.holdings, map, d.pension);
      cache = null;
      if (!$('app').hidden) render();
      else officialChart();
    })
    .catch(() => {
      officialState = 'error';
    });
}

/** Holding groups start closed every time the app opens (v1.29: the open state is no longer remembered). */
function openGroups(): Set<string> {
  return new Set();
}

type OfcPeriod = 'avg5' | 'avg3' | 'ytd';
const OFC: [OfcPeriod, 'ofc5' | 'ofc3' | 'ofcY'][] = [['avg5', 'ofc5'], ['avg3', 'ofc3'], ['ytd', 'ofcY']];
const ofcPeriod = (): OfcPeriod => (OFC.some(([k]) => k === get(KEYS.ofcPeriod)) ? (get(KEYS.ofcPeriod) as OfcPeriod) : 'avg5');

/**
 * Official returns chart: one colour per vendor. Vendors take palette slots in the order they first
 * appear in the Holdings tab, so a vendor keeps its colour; from the 9th on (or no vendor) → "Other".
 */
function vendorSlots(all: Holding[]): Map<string, string> {
  const m = new Map<string, string>();
  for (const h of all) {
    const v = h.vendor.trim();
    if (v && !m.has(v.toLowerCase())) m.set(v.toLowerCase(), m.size < 8 ? 'c' + (m.size + 1) : 'cO');
  }
  return m;
}
/** Holding id picked in the official returns chart (its list row is highlighted). */
let ofcSel: string | null = null;

/** Holdings panel, bottom: one column chart comparing the official return of every holding that has one. */
function officialChart(): void {
  const el = $('ofc');
  const H = (data?.holdings ?? []).filter((h) => h.official?.some((x) => x.o));
  if (!H.length) {
    el.innerHTML = '';
    return;
  }
  if (ofcSel && !H.some((h) => h.id === ofcSel)) ofcSel = null;
  const k = ofcPeriod();
  // A holding split between tracks: the tracks' figures weighted by their share (tracks without one left out).
  const val = (h: Holding) => {
    const v = h.official!.filter((x) => x.o?.[k] != null);
    const w = v.reduce((a, x) => a + x.w, 0);
    return w ? v.reduce((a, x) => a + x.w * x.o![k]!, 0) / w : null;
  };
  const cols = H.map((h) => ({ h, v: val(h) })).sort((a, b) => (b.v ?? -1e9) - (a.v ?? -1e9));
  const vs = cols.map((c) => c.v).filter((x): x is number => x != null);
  const hi = Math.max(1, ...vs);
  const lo = Math.min(0, ...vs);
  // SVG in a fixed coordinate box, scaled to the panel width. Labels are short and slanted.
  const W = 340, L = 26, top = 18, plotH = 150, labH = 52, n = cols.length;
  const slot = (W - L) / n, bw = Math.min(28, slot * 0.66);
  const y = (v: number) => top + ((hi - v) / (hi - lo)) * plotH;
  const y0 = y(0);
  const rtl = document.documentElement.dir === 'rtl';
  const slots = vendorSlots((data?.holdings ?? []).filter((h) => h.official?.length));
  const vc = (h: Holding) => slots.get(h.vendor.trim().toLowerCase()) ?? 'cO';
  let svg = `<line x1="${L}" x2="${W}" y1="${y0}" y2="${y0}" class="ofax"/>`;
  cols.forEach(({ h, v }, i) => {
    // Best first, in reading order (right to left in Hebrew).
    const cx = L + slot * (rtl ? n - 1 - i : i) + slot / 2;
    const dim = ofcSel && ofcSel !== h.id ? ' dim' : '';
    svg += `<g class="ofc-col${dim}${ofcSel === h.id ? ' sel' : ''}" data-oh="${esc(h.id!)}" role="button" tabindex="0" aria-label="${esc(h.name)}: ${v == null ? '–' : v.toFixed(1) + '%'}">`;
    svg += `<rect x="${(cx - slot / 2).toFixed(1)}" y="0" width="${slot.toFixed(1)}" height="${top + plotH + labH}" class="ofhit"/>`;
    if (v != null) {
      const y1 = Math.min(y(v), y0), hgt = Math.max(1, Math.abs(y(v) - y0));
      svg += `<rect x="${(cx - bw / 2).toFixed(1)}" y="${y1.toFixed(1)}" width="${bw.toFixed(1)}" height="${hgt.toFixed(1)}" rx="3" class="${vc(h)}"/>`;
      svg += `<text x="${cx.toFixed(1)}" y="${(v >= 0 ? y1 - 4 : y1 + hgt + 11).toFixed(1)}" class="ofvl${v < 0 ? ' neg' : ''}">${v.toFixed(1)}</text>`;
    } else svg += `<text x="${cx.toFixed(1)}" y="${(y0 - 4).toFixed(1)}" class="ofvl na">–</text>`;
    const ly = top + plotH + (lo < 0 ? 22 : 12);
    svg += `<text x="${cx.toFixed(1)}" y="${ly}" transform="rotate(-40 ${cx.toFixed(1)} ${ly})" class="ofnm">${esc(shortName(h))}</text></g>`;
  });
  const last = Math.max(...H.flatMap((h) => h.official!.map((x) => x.o?.period ?? 0)));
  const missing = cols.filter((c) => c.v == null).length;
  const seen = new Map<string, string>();
  for (const h of H) { const v = h.vendor.trim(); if (v && vc(h) !== 'cO' && !seen.has(vc(h))) seen.set(vc(h), v); }
  const types = [...seen].sort((a, b) => Number(a[0].slice(1)) - Number(b[0].slice(1))).map(([c, v]) => `<span><i class="sw ${c}"></i>${esc(v)}</span>`)
    .concat(H.some((h) => vc(h) === 'cO') ? [`<span><i class="sw cO"></i>${t('ofcOther')}</span>`] : []);
  const sel = cols.find((c) => c.h.id === ofcSel);
  el.innerHTML = `<div class="addh" style="margin-top:14px">${t('ofcT')} <span class="lbl">${t(k === 'ytd' ? 'ofcSubY' : 'ofcSub')}</span></div>`
    + `<div class="seg" role="group" aria-label="${t('ofcT')}">${OFC.map(([p, l]) => `<button type="button" data-ofp="${p}" aria-pressed="${p === k}" class="${p === k ? 'on' : ''}">${t(l)}</button>`).join('')}</div>`
    + `<div class="leg">${types.join('')}</div>`
    + `<svg class="ofsvg" viewBox="0 0 ${W} ${top + plotH + labH}" role="img" aria-label="${t('ofcT')}: ${t(OFC.find(([p]) => p === k)![1])}">${svg}</svg>`
    + (sel
      ? `<div class="ofsel"><span><b>${esc(shortName(sel.h))}</b> · ${esc(sel.h.name)} · ${esc(ty(sel.h.type))}${sel.h.owner ? ' · ' + esc(sel.h.owner) : ''}: <b>${sel.v == null ? '–' : sel.v.toFixed(1) + '%'}</b></span><button type="button" class="s" data-ofgo="1">${t('ofcShow')}</button></div>`
      : `<div class="dnote">${t('ofcTap')}</div>`)
    + `<div class="dnote">${t('ofcN', { d: period(last) })}${missing ? ' ' + t('ofcMiss', { n: missing }) : ''}${deps.demo() ? ' ' + t('ofDemo') : ''}</div>`;
  markSelected();
}

/** Highlights the list row of the holding picked in the chart (opening its group). */
function markSelected(go = false): void {
  document.querySelectorAll('#hl .g.hsel').forEach((e) => e.classList.remove('hsel'));
  if (!ofcSel) return;
  const i = holdRows.findIndex((x) => x.h.id === ofcSel);
  const r = i >= 0 ? document.querySelector<HTMLElement>(`#hl .g[data-h="${i}"]`) : null;
  if (!r) return;
  r.classList.add('hsel');
  const d = r.closest<HTMLDetailsElement>('details.hgd');
  if (d && !d.open) d.open = true;
  if (go) r.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

const period = (p: number) => new Date(Math.floor(p / 100), (p % 100) - 1, 1).toLocaleDateString(locale(), { month: 'short', year: 'numeric' });

const DBNAME = { gemel: 'Gemel-Net', bituach: 'Bituach-Net', pensia: 'Pensia-Net' } as const;

/** Official figures per track, and where the return used comes from (holding or pension fund popup). */
function tracksSection(x: { db: 'gemel' | 'bituach' | 'pensia'; official?: { id: number; w: number; o: Official | null }[]; ret: number; retSheet?: number; blank?: boolean; feeYours: number | null; feeLabel: 'ofFee' | 'ofFeeP' }): string {
  const src = DBNAME[x.db];
  let body = sec(t('ofT', { s: src }));
  if (officialState === 'loading') return body + `<div class="dnote">${t('ofLoading')}</div>`;
  if (officialState === 'error' || !x.official) return body + `<div class="dnote">${t('ofErr')}</div>`;
  const many = x.official.length > 1;
  for (const { id, w, o } of x.official) {
    const share = many ? ' · ' + t('ofShare', { p: Math.round(w * 100) }) : '';
    if (!o) {
      body += row(t('ofTrack', { n: id }) + share, `<span class="bad">${t('ofNF', { s: x.db === 'bituach' ? 'Bituach-Net / Gemel-Net' : src })}</span>`);
      continue;
    }
    body += `<div class="oft"><b>${t('ofTrack', { n: id })}</b> · ${esc(o.name)}${share}${o.db !== x.db ? ' · ' + DBNAME[o.db] : ''}</div>`
      + row(t('ofAvg5'), o.avg5 != null ? pct(o.avg5) : x.blank ? t('ofNo5d', { r: pct(DEFAULT_FUND_RET) }) : t('ofNo5', { r: pct(x.retSheet) }))
      + row(t('ofAvg3'), pct(o.avg3)) + row(t('ofYtd', { d: period(o.period) }), pct(o.ytd))
      + row(t(x.feeLabel), pct(o.fee) + (x.feeYours != null ? ' · ' + t('ofYours', { f: pct(x.feeYours) }) : ''))
      + row(t('ofStocks'), pct(o.stocksPct, 1)) + row(t('ofAbroad'), pct(o.foreignPct, 1));
  }
  return body + `<div class="dnote">${t(many ? 'ofNw' : 'ofN', { r: pct(x.ret), s: pct(x.blank ? null : x.retSheet) })}${deps.demo() ? ' ' + t('ofDemo') : ''}</div>`;
}

function officialSection(h: Holding): string {
  if (!h.info?.fundNumber || !(h.group === 'study_fund' || h.group === 'fund')) return '';
  return tracksSection({ db: dbFor(h), official: h.official, ret: h.ret, retSheet: h.retSheet, blank: h.retBlank, feeYours: h.info.managementFeePct, feeLabel: 'ofFee' });
}

/** expected_yearly_cost row(s): the total, and each fund's part when there are several. */
function costRows(raw: string | undefined): string {
  const ps = costParts(raw);
  if (!ps.length) return '';
  const tot = costTotal(raw);
  let out = row(t('ecL'), tot == null ? `<span class="lbl">${t('ecUnknown')}</span>` : pct(tot, 2));
  if (ps.length > 1) out += ps.map((p, i) => row(`<span class="lbl">· ${t('ecPart', { n: i + 1, p: Math.round(p.w * 100) })}</span>`, `<span class="lbl">${p.v == null ? '?' : pct(p.v, 2)}</span>`)).join('');
  return out + `<div class="dnote">${t('ecN')}</div>`;
}

/** Opens the main screen once the sheet has been read (and checked on first run). */
export function showApp(): void {
  if (!data) return;
  const c = deps.client();
  if (!deps.demo() && c) markChecked(c.id);
  deps.onReady();
  // Live pills (v1.46): drawn from the rows just read, then re-read every 10 s (not in example mode).
  const demo = deps.demo();
  showQuotes(quotes(data.settingsRows, data.holdingsRows), demo ? null : new Date(), demo);
  if (demo) stopQuotes();
  else startQuotes(() => deps.client());
  runEggs(!demo && eggsAllowed(data.settingsRows), !!cache && cache.r.res.length > 0 && cache.r.res.every((x) => x.ok));
  render();
}

/** Drops loaded data (change sheet, sign out, forget). */
export function clearData(): void {
  data = null;
  cache = null;
  pending = [];
  updatedLine();
}

// ---------- model inputs ----------

function whatIf(): WhatIf {
  const ra = inp('ra').value.trim();
  return {
    scenario: $<HTMLSelectElement>('sc').value as Scenario,
    monthlySaving: N('ms'),
    yearlyFreeCash: N('fc'),
    yearlyGrantUSD: N('gr'),
    inflationOn: inflationOn(),
    inflationRatePct: N('ir'),
    capitalGainsTaxPct: N('cg'),
    incomeTaxPct: N('it'),
    countUnvested: inp('uv').checked,
    reserve: N('rd'),
    retirementAge: ra === '' ? null : parseFloat(ra),
    allowance: N('al'),
    pensionDepositGrowthPct: N('pg'),
    pensionCreditPoints: N('pt'),
    oldAgeAllowance: N('po'),
  };
}

function allGoals(): Goal[] {
  return data ? [...data.goals.goals, ...pending] : [];
}

function model() {
  const d = data!;
  const w = whatIf();
  const goals = resolveGoals(allGoals(), { birthYear: d.settings.birthYear, retirementAge: w.retirementAge, pensionStartAge: d.settings.pensionStartAge, allowance: w.allowance }, start);
  const p = buildParams(d.settings, w, start, retirementYear(goals), d.loans);
  return { w, goals, p };
}

// ---------- render ----------

export function render(): void {
  if (!data) return;
  inflationBar();
  const d = data;
  const { w, goals, p } = model();
  const S = d.settings;
  $('scn').textContent = t('scf', { f: S.returnFactors[w.scenario] });
  $('rb').hidden = !d.goals.reserveRow;
  $('ri').textContent = S.birthYear != null ? t('ri', { b: S.birthYear, p: S.pensionStartAge }) : t('noBirth');

  const td = today(d.holdings, p);
  $('pre').textContent = f(td.preTax);
  $('post').textContent = f(td.postTax);
  const pe = d.pension.reduce((a, x) => a + x.balance, 0);
  $('tax').textContent = t('est') + ' ' + f(td.tax) + ' · ' + t('penl') + ' (' + f(pe) + ')';
  // Loans are not subtracted from the headline; "after debts" shows the net figure.
  const owed = d.loans.reduce((a, l) => a + l.balance, 0);
  $('debtW').hidden = owed <= 0;
  $('debt').textContent = owed > 0 ? f(td.postTax - owed) : '';
  // display_currency: bottom-line totals only (SPEC 3.1).
  const dc = String(S.raw.display_currency ?? '').trim().toUpperCase();
  const rate = S.fx[dc];
  const sym: Record<string, string> = { USD: '$', EUR: '€' };
  $('dcur').textContent = dc && dc !== 'ILS' && rate
    ? t('dcur', { c: dc, a: '\u2066' + (sym[dc] ?? '') + Math.round(td.postTax / rate).toLocaleString('en-US') + '\u2069', b: '\u2066' + (sym[dc] ?? '') + Math.round(td.preTax / rate).toLocaleString('en-US') + '\u2069' })
    : '';

  const key = JSON.stringify([p, goals.map((g) => [g.name, g.amount, g.year, g.month, g.spend, g.retirement, g.endYear, g.monthly, g.everyYears, g.untilYear]), d.fetchedAt]);
  if (!cache || cache.key !== key) {
    const snaps: Snapshot[] = [];
    const r = simulate(d.holdings, goals, p, { snaps });
    cache = { key, snaps, r, free: null, fm: freeMoney(d.holdings, goals, p), p, goals };
    // The free-money curve is the slow part (SPEC 6.7): draw the panels first, add the line right after.
    const c = cache;
    setTimeout(() => {
      if (cache !== c) return;
      c.free = freeCurve(c.snaps, c.p, c.goals, c.r.end);
      tmView();
    }, 0);
  }
  freeView(cache.fm);
  pensionView(w, cache.goals);
  retView(cache.goals, cache.r, cache.fm);
  tmView();
  // Use the cached goal objects: results point at them (the retirement goal is rebuilt each render).
  goalsView(cache.r, cache.goals, td.liquidPostTax, w.reserve);

  overview(td.byType, d.holdings.filter((h) => included(h, p)));
  renderFeeCheck(d.holdings, d.pension);
  renderTools({ holdings: d.holdings, pension: d.pension, factor: p.returnFactor, scenario: $<HTMLSelectElement>('sc').selectedOptions[0]?.textContent ?? '', inflation: p.inflationOn ? p.inflationRate : null, snaps: cache.snaps, pensionBal: pensionBalances,
    cgTax: p.cgTax, incomeTax: p.incomeTax,
    goals: cache.goals.filter((g) => !g.series).map((g) => ({ name: goalName(g.name, g.nameHe), months: goalStep(start, g) })).filter((g) => g.months > 0),
    peers: (db, period) => (deps.demo() ? Promise.resolve(peersFrom(db, examplePeerRecords(db, period))) : fetchPeers(db, period)) });
  maybeLogHistory(d, td, p);
  showLastLine();
  autoBackup(__APP_VERSION__);
}

// ---------- history log (SPEC v1.42) ----------

/** The data a History line was already considered for (once per load). */
let historyDone: SheetData | null = null;

/**
 * Adds a History line (and one HistoryDetail line per holding) when the last one is old enough or your data changed.
 * Waits for the official returns, so the projected retirement amount uses them. Quietly does nothing in example mode,
 * when signed out, or if the write fails (e.g. a read-only sheet).
 */
function maybeLogHistory(d: SheetData, td: { preTax: number; postTax: number; liquidPostTax: number }, p: Params): void {
  if (deps.demo() || historyDone === d || officialState === 'loading' || !cache) return;
  const c = deps.client();
  if (!c) return;
  historyDone = d;
  const now = new Date();
  const reason = shouldLog(d.history[d.history.length - 1], now, d.settings.historyIntervalDays, d.fingerprint);
  if (!reason) return;
  const rg = cache.r.res.find((x) => x.g.retirement);
  const atRet = rg ? cache.r.pts[Math.min(rg.k, cache.r.pts.length - 1)][2] * (p.inflationOn ? Math.pow(1 + p.inflationRate, rg.k / 12) : 1) : null;
  const detail = [
    ...d.holdings.filter((h) => !h.synthetic).map((h) => ({
      id: h.id ?? '', name: h.name, type: h.type, value: h.value, deposited: h.deposited, amount: h.info?.amount ?? null,
      currency: h.info?.currency ?? 'ILS', rate: h.info?.rate ?? null, ret: h.ret, src: bestSource(h),
    })),
    ...d.pension.map((x, i) => ({ id: 'P' + (i + 1), name: x.name, type: 'Pension', value: x.balance, deposited: null, amount: x.balance, currency: 'ILS', rate: 1, ret: x.returnPct, src: bestSource(x) })),
  ];
  const snap = {
    date: now, reason, preTax: td.preTax, postTax: td.postTax, liquidPostTax: td.liquidPostTax,
    pension: d.pension.reduce((a, x) => a + x.balance, 0), free: cache.fm.free,
    retirementYear: retirementYear(cache.goals), atRetirement: atRet, fingerprint: d.fingerprint, version: __APP_VERSION__, detail,
  };
  // At most one line a day: a later change replaces today's line.
  const last = d.history[d.history.length - 1];
  const replace = last && sameDay(last.date, now) ? last.row : null;
  writeHistory(c, d.tabs, d.historyHeader, snap, replace)
    .then(() => {
      if (!d.tabs.includes(HISTORY_TAB)) d.tabs.push(HISTORY_TAB);
      d.historyHeader = [...HISTORY_COLS];
      const pt = { row: replace ?? (last ? Math.max(...d.history.map((x) => x.row)) + 1 : 2), date: now, preTax: snap.preTax, postTax: snap.postTax, fingerprint: d.fingerprint };
      if (replace) d.history[d.history.length - 1] = pt;
      else d.history.push(pt);
    })
    .catch(() => {
      /* Not critical: the next load tries again. */
    });
}

/** Pie colour per holding type: a fixed slot per type, so a type keeps its colour whatever else is there. */
const TYPE_SLOT = ['Study fund', 'Investment fund', 'Savings plan', 'Brokerage', 'Cash', 'Stocks', 'Stocks (unvested)', 'Stock reinvestment'];
const typeSlot = (type: string) => { const i = TYPE_SLOT.indexOf(type); return i < 0 ? 'cO' : 'c' + (i + 1); };

/** Holdings panel, top (seen when open): a donut of money by type with its list, then stock and foreign exposure. */
function overview(bk: Record<string, number>, H: Holding[]): void {
  // Fixed type order (not by size): neighbouring slices are then always neighbouring palette slots, which are checked to tell apart.
  const rank = (k: string) => { const i = TYPE_SLOT.indexOf(k); return i < 0 ? 99 : i; };
  const items = Object.keys(bk).map((k) => ({ k, v: bk[k] })).sort((a, b) => rank(a.k) - rank(b.k));
  const tt = items.reduce((a, x) => a + x.v, 0);
  const pc = (v: number) => (tt ? Math.round((v / tt) * 100) : 0);
  // Donut: slices clockwise from 12 o'clock; a 2px card-coloured stroke separates them.
  const R = 50, r0 = 31, C = 56;
  let a0 = -Math.PI / 2, svg = '';
  const pt = (a: number, rr: number) => `${(C + rr * Math.cos(a)).toFixed(2)} ${(C + rr * Math.sin(a)).toFixed(2)}`;
  for (const x of items) {
    const share = tt ? x.v / tt : 0;
    const a1 = a0 + share * 2 * Math.PI - (share >= 1 ? 1e-4 : 0);
    const big = a1 - a0 > Math.PI ? 1 : 0;
    svg += `<path class="${typeSlot(x.k)}" d="M${pt(a0, R)} A${R} ${R} 0 ${big} 1 ${pt(a1, R)} L${pt(a1, r0)} A${r0} ${r0} 0 ${big} 0 ${pt(a0, r0)}Z"><title>${esc(ty(x.k))}: ${f(x.v)} · ${pc(x.v)}%</title></path>`;
    a0 = a1;
  }
  svg += `<text x="${C}" y="${C - 2}" class="ovc v">${(tt / 1e6).toFixed(tt >= 1e7 ? 0 : 1)}M</text><text x="${C}" y="${C + 12}" class="ovc">₪</text>`;
  $('bk').innerHTML = items.length
    ? `<div class="ov"><svg viewBox="0 0 112 112" role="img" aria-label="${esc(t('byType'))}">${svg}</svg><div class="ovl">`
      + items.map((x) => `<div class="bk"><span><i class="sw ${typeSlot(x.k)}"></i>${esc(ty(x.k))}</span><span>${f(x.v)} · ${pc(x.v)}%</span></div>`).join('')
      + '</div></div>'
    : '';
  const e = exposure(H);
  const row = (title: string, s: Split, yes: string, no: string, cls: string) => {
    const all = s.yes + s.no + s.unknown;
    if (!all) return '';
    const p0 = (v: number) => Math.round((v / all) * 100);
    const seg = (v: number, c: string, lbl: string) => (v / all >= 0.005 ? `<i class="${c}" style="width:${((v / all) * 100).toFixed(2)}%" title="${esc(lbl)}: ${f(v)} · ${p0(v)}%"></i>` : '');
    const key = (v: number, c: string, lbl: string) => (v / all >= 0.005 ? `<span><i class="sw ${c}"></i>${esc(lbl)} ${p0(v)}%</span>` : '');
    return `<div class="exr"><div class="exh"><span>${esc(title)}</span><b>${p0(s.yes)}%</b></div>`
      + `<div class="exbar" role="img" aria-label="${esc(title)}: ${p0(s.yes)}%">${seg(s.yes, cls, yes)}${seg(s.no, 'no', no)}${seg(s.unknown, 'unk', t('exUnk'))}</div>`
      + `<div class="exk">${key(s.yes, cls, yes)}${key(s.no, 'no', no)}${key(s.unknown, 'unk', t('exUnk'))}</div></div>`;
  };
  $('ex').innerHTML = row(t('exStocks'), e.stocks, t('exYesS'), t('exNoS'), 'c1') + row(t('exAbroad'), e.foreign, t('exYesF'), t('exNoF'), 'c7')
    + `<div class="dnote">${esc(t('exN'))}</div>`;
}

function freeView(fm: FreeMoney): void {
  $('fm').textContent = f(fm.free);
  let s = t('freeN');
  const n = fm.note;
  if (n.kind === 'limited') s += ' ' + t('lim') + ' ' + goalName(n.goal.name, n.goal.nameHe) + ' (' + n.goal.year + ').';
  if (n.kind === 'allReserved') s = t('allRes');
  if (n.kind === 'impossible') s = t('none2');
  if (n.kind === 'saveMore') s = t('none1', { x: f(n.perMonth) });
  $('fn').textContent = s;

  const L = fm.liquid;
  let bar = '';
  let lg = '';
  const row = (c: string, name: string, v: number, note?: string) =>
    `<div class="lg"><span><b style="background:${c}"></b>${name}${note ? ` <span class="lbl">${note}</span>` : ''}</span><span>${f(v)}</span></div>`;
  const seg = (c: string, v: number) => {
    if (L > 0 && v > 0.5) bar += `<i style="width:${(v / L) * 100}%;background:${c}"></i>`;
  };
  if (whatIf().reserve > 0) {
    seg('var(--c-res)', fm.reserve);
    lg += row('var(--c-res)', esc(t('rdf')), fm.reserve);
  }
  if (data?.loans.length) {
    seg('var(--c-loan)', fm.loanSetAside);
    lg += row('var(--c-loan)', esc(t('lnRepL')), fm.loanSetAside, fm.loanSetAside > 0.5 ? '' : esc(t('cfs')));
  }
  if (fm.hasRetirement) {
    seg('var(--c-ret)', fm.retirementSetAside);
    lg += row('var(--c-ret)', esc(t('erg')), fm.retirementSetAside, fm.retirementSetAside > 0.5 ? '' : esc(t('cfs')));
  }
  if (fm.otherCount) {
    seg('var(--c-goal)', fm.otherSetAside);
    lg += row('var(--c-goal)', esc(t('ogl')) + ' (' + fm.otherCount + ')', fm.otherSetAside, fm.otherSetAside > 0.5 ? '' : esc(t('cfs')));
  }
  seg('var(--free)', fm.free);
  lg += row('var(--free)', esc(t('freeL')), fm.free);
  $('cm').innerHTML = bar;
  $('cl').innerHTML = lg;
}

function dateAt(k: number, month: 'short' | 'long' = 'short'): string {
  const m = monthAt(start, k);
  return new Date(m.year, m.month0, 1).toLocaleDateString(locale(), { month, year: 'numeric' });
}

function dur(k: number): string {
  const y = Math.floor(k / 12), m = k % 12, he = getLang() === 'he';
  return (y ? y + (he ? ' שנ׳ ' : 'y ') : '') + (m ? m + (he ? ' חו׳' : 'm') : '') || (he ? 'עכשיו' : 'now');
}

function pensionView(w: WhatIf, goals: Goal[]): void {
  const S = data!.settings;
  const has = S.birthYear != null;
  lastCoverage = null;
  $('pnBody').hidden = !has;
  $('pnNo').hidden = has;
  pensionBalances = [];
  if (!has) {
    $('pnS').textContent = '';
    return;
  }
  const rety = retirementYear(goals);
  const pr = projectPension(data!.pension, {
    start, birthYear: S.birthYear!, pensionStartAge: S.pensionStartAge, retirementYear: rety,
    depositGrowthPct: w.pensionDepositGrowthPct, exemptPct: S.pensionExemptPct, exemptCeiling: S.pensionExemptCeiling,
    creditPoints: w.pensionCreditPoints, oldAgeAllowance: w.oldAgeAllowance, allowance: w.allowance,
    inflationOn: w.inflationOn, inflationRate: w.inflationRatePct / 100,
  });
  pensionBalances = pr.funds.map((x) => x.balances);
  const inf = w.inflationOn ? Math.pow(1 + w.inflationRatePct / 100, pr.kEnd / 12) : 1;
  $('pfl').innerHTML = pr.funds
    .map((x) => `<div class="g"><div class="gh"><div><b>${esc(x.fund.name)}</b><div class="lbl">${esc(x.fund.owner)} · ${f(x.fund.balance)} → ${f(x.final / inf)}</div></div><div>${f(x.monthly / inf)}<div class="lbl">/${t('mo2')}</div></div></div></div>`)
    .join('');
  $('pn1').textContent = f(pr.total);
  $('pn2').textContent = f(pr.monthlyPreTax);
  $('pn3').textContent = f(pr.monthlyAfterTax);
  $('pnS').textContent = f(pr.monthlyPreTax) + '/' + t('mo2');
  $('pn4').textContent = pr.coverage == null ? '–' : Math.round(pr.coverage * 100) + '%';
  lastCoverage = pr.coverage;
  lastPension = { total: pr.total, monthlyPreTax: pr.monthlyPreTax, monthlyAfterTax: pr.monthlyAfterTax };
  $('pn5').textContent = t('pnote', {
    n: f(pr.today), d: f(pr.deposits), f: f(pr.fees), y: rety ?? S.birthYear! + S.pensionStartAge, p: S.pensionStartAge,
    x: S.pensionExemptPct, c: f(S.pensionExemptCeiling), z: w.pensionCreditPoints, m: w.inflationOn ? '' : t('pnom'),
  });
}

export function tmView(): void {
  if (!cache || !data) return;
  const { r, snaps, p, goals } = cache;
  const sl = inp('tm');
  const mx = r.pts[r.pts.length - 1][0];
  sl.max = String(mx);
  const k = Math.min(mx, Math.max(0, parseInt(sl.value, 10) || 0));
  const infl = p.inflationOn ? Math.pow(1 + p.inflationRate, k / 12) : 1;
  const pt = r.pts[k];
  $('th').textContent = k === 0 ? t('now') : t('stat', { d: dateAt(k, 'long') });
  $('t1').textContent = f(pt[1]);
  $('t2').textContent = f(pt[2]);
  $('t3').textContent = f(freeAt(snaps[k], p, goals.slice().sort(goalOrder), r.end));

  const S = data.settings;
  const rety = retirementYear(goals);
  const yearTicks: { k: number; label: string }[] = [];
  // The past from the History tab (v1.42): months before now, in the same money as the projection.
  const past = pastPoints(data.history, new Date(), p.inflationOn ? p.inflationRate : null);
  const firstYear = past.length ? monthAt(start, Math.floor(past[0][0])).year + 1 : start.year + 1;
  for (let y = firstYear; y <= r.end; y++) yearTicks.push({ k: stepOf(start, y, 0), label: String(y) });
  const band = rety != null && S.birthYear != null
    ? { k1: stepOf(start, rety, 0), k2: stepOf(start, S.birthYear + S.pensionStartAge, 0), label1: t('agel', { a: rety - S.birthYear }), label2: t('agel', { a: S.pensionStartAge }) }
    : null;
  $('chart').innerHTML = chartSvg({ pts: r.pts, res: r.res, free: cache.free ?? [], sel: k, yearTicks, band, past, nowLabel: t('now') });

  // Holdings at the selected month.
  const s = snaps[k];
  curK = k;
  const gi = (x: Slot) => GROUPS.indexOf(x.h.group ?? 'fund');
  holdRows = s.S.filter((x) => !(x.h.synthetic && x.b < 1)).sort((a, b) => gi(a) - gi(b) || b.b - a.b);
  const rows = holdRows
    .map((x, i) => {
      const h = x.h;
      const pre = x.b / infl;
      const post = (x.b - taxOf(h, x.b, x.d, p.cgTax, p.incomeTax)) / infl;
      const inc = h.type === 'Pension' ? false : h.type === 'Stocks (unvested)' ? p.countUnvested : h.include;
      const meta = esc(ty(h.type)) + (h.synthetic ? ' · ' + t('avgr', { r: h.ret.toFixed(1) }) : ' · ' + t('r5') + ' ' + h.ret.toFixed(1) + '%' + (h.official?.some((x) => x.o?.avg5 != null) ? ' ' + t('ofMark') : '') + noOff(h))
        + (h.vendor ? ' · ' + esc(h.vendor) : '') + (h.owner ? ' · ' + esc(h.owner) : '') + (inc ? '' : ' · ' + t('sepn'));
      return `<div class="g" data-h="${i}"><div class="gh"><div><b>${esc(h.synthetic ? t('sre') : h.name)}</b>${retPill(h)}<div class="lbl">${meta}</div></div><div><div>${t('legPre')} ${f(pre)}</div>${h.type === 'Pension' ? '' : `<div class="lbl">${t('legPost')} ${f(post)}</div>`}</div></div></div>`;
    });
  const pens = data.pension.map((fd, i) => {
    const bs = pensionBalances[i];
    const v = bs ? bs[Math.min(k, bs.length - 1)] : fd.balance;
    return `<div class="g" data-pf="${i}"><div class="gh"><div><b>${esc(fd.name)}</b>${pensionPill(fd)}<div class="lbl">${esc(ty('Pension'))}${fd.owner ? ' · ' + esc(fd.owner) : ''}${noOff(fd)}</div></div><div><div>${t('legPre')} ${f(v / infl)}</div></div></div></div>`;
  });
  $('hsT').textContent = t('hold') + ' (' + (rows.length + pens.length) + ')';
  $('hsK').textContent = k === 0 ? t('atToday') : dateAt(k, 'short');
  // One sub-section per group, in GROUPS order, then pension funds.
  // Each group collapses on its own: closed when the app opens, and kept as the user leaves it while it runs
  // (taken from the sections on screen).
  const shown = document.querySelectorAll<HTMLDetailsElement>('#hl details.hgd');
  const open = shown.length ? new Set([...shown].filter((d) => d.open).map((d) => d.dataset.g!)) : openGroups();
  const group = (g: string, name: string, n: number, sum: number, body: string) =>
    `<details class="hgd" data-g="${g}"${open.has(g) ? ' open' : ''}><summary class="hgrp"><span>${name} (${n})</span><span>${f(sum / infl)}</span></summary>${body}</details>`;
  let html = '';
  for (const g of GROUPS) {
    const idx = holdRows.map((x, i) => (x.h.group ?? 'fund') === g ? i : -1).filter((i) => i >= 0);
    if (!idx.length) continue;
    html += group(g, t(('grp_' + g) as 'grp_fund'), idx.length, idx.reduce((a, i) => a + holdRows[i].b, 0), idx.map((i) => rows[i]).join(''));
  }
  if (pens.length) {
    const sum = data.pension.reduce((a, fd, i) => a + (pensionBalances[i] ? pensionBalances[i]![Math.min(k, pensionBalances[i]!.length - 1)] : fd.balance), 0);
    html += group('pension', t('grp_pension'), pens.length, sum, pens.join(''));
  }
  $('hl').innerHTML = html;
  officialChart();
  loansView(s, infl);
}

/** Loans panel: what is owed at the selected month, the repayment plan and whether it is funded. */
function loansView(s: Snapshot, infl: number): void {
  const L = data!.loans;
  $('lnCard').hidden = !L.length;
  if (!L.length) return;
  let total = 0;
  $('lnl').innerHTML = L.map((l, i) => {
    const owed = s.D[i] ?? 0;
    total += owed / infl;
    const z = cache?.r.res.find((x) => x.g.loan === l);
    const months = loanMonths(l);
    const plan = l.kind === 'installments'
      ? t('lnPerMo', { a: f(l.monthlyPayment) }) + (months != null ? ' · ' + t('lnUntil', { d: dateAt(months) }) : '')
      : t('lnOn', { d: new Date(l.year, l.month - 1, 1).toLocaleDateString(locale(), { month: 'short', year: 'numeric' }) });
    const meta = (l.kind === 'installments' ? t('lnInst') : t('lnLump')) + (l.ratePct ? ' · ' + l.ratePct + '%' : '') + (l.owner ? ' · ' + esc(l.owner) : '');
    const status = z ? `<div>${pill(z.ok, z.ok ? t('on') : t('sh') + ' ' + f(z.short))}</div>` : '';
    return `<div class="g" data-ln="${i}"><div class="gh"><div><b>${esc(l.name)}</b><div class="lbl">${meta}</div><div class="lbl">${plan}</div></div>`
      + `<div><div class="${owed > 0 ? 'bad' : 'ok'}">${owed > 0 ? '−' + f(owed / infl) : t('lnPaidOff')}</div>${status}</div></div></div>`;
  }).join('');
  $('lnS').textContent = t('lnPanel') + ' (' + L.length + ')';
  $('lnTot').textContent = total > 0 ? '−' + f(total) : t('lnPaidOff');
}

/** Early retirement panel: when, how much, whether it is funded, and what changes. */
function retView(goals: Goal[], r: SimResult, fm: FreeMoney): void {
  const S = data!.settings;
  const g = goals.find((x) => x.retirement);
  let body = '';
  let key = '';
  if (S.birthYear == null) body = `<div class="lbl">${t('noBirth')}</div>`;
  else if (!g) {
    body = `<div class="lbl">${t('retNone')}</div>`;
    key = t('retOff');
  } else {
    const z = r.res.find((x) => x.g === g);
    const age = g.year - S.birthYear;
    const years = Math.max(0, (g.endYear ?? g.year) - g.year + 1);
    const status = z ? pill(z.ok, z.ok ? t('on') : t('sh') + ' ' + f(z.short)) : '–';
    const ym = (y: number, m0: number) => new Date(y, m0, 1).toLocaleDateString(locale(), { month: 'short', year: 'numeric' });
    body = row(t('retStart'), `${ym(g.year, 0)} · ${t('agel', { a: age })}`)
      + row(t('retEnd'), ym(g.endYear ?? g.year, 11))
      + row(t('retPen'), `${ym(S.birthYear + S.pensionStartAge, 0)} · ${t('agel', { a: S.pensionStartAge })}`)
      + row(t('dYears'), String(years))
      + row(t('dMonthly'), f(g.monthly ?? 0))
      + row(t('dTotal'), f(g.amount))
      + row(t('dStatus'), status)
      + row(t('retAside'), fm.retirementSetAside > 0.5 ? f(fm.retirementSetAside) : t('cfs'))
      + (lastCoverage != null ? row(t('retCov'), Math.round(lastCoverage * 100) + '%') : '')
      + `<div class="dnote">${t('retWhat')}</div>`;
    key = `${t('agel', { a: age })} ${z ? pill(z.ok, z.ok ? t('on') : t('sh')) : ''}`;
  }
  $('retBody').innerHTML = body;
  $('retK').innerHTML = key;
}

/** 🤔 on each panel: a short explanation. */
const PANEL_HELP: Record<string, [Parameters<typeof t>[0], Parameters<typeof t>[0]]> = {
  today: ['todayT', 'hToday'], proj: ['proj', 'hProj'], goals: ['goals', 'hGoals'],
  ret: ['erg', 'hRet'], loans: ['lnPanel', 'hLoans'], pen: ['pen', 'hPen'], hold: ['hold', 'hHold'], ass: ['assum', 'hAss'], fee: ['fcT', 'hFee'], tproj: ['tpT', 'hTproj'], tfees: ['tfT', 'hTfees'], tfind: ['tkT', 'hTfind'], tplace: ['tnT', 'hTplace'],
};

function panelHelp(key: string): void {
  const h = PANEL_HELP[key];
  if (h) openDialog(t(h[0]), '', `<div class="dhelp">${t(h[1])}</div>`);
}

function goalsView(r: SimResult, goals: Goal[], liquidNow: number, reserve: number): void {
  let o = '';
  if (reserve > 0) {
    const cv = liquidNow >= reserve;
    o += `<div class="g" data-res="1"><div class="gh"><div><b>${esc(t('rdf'))}</b><div class="lbl">${f(reserve)} · ${t('resv')}</div></div><div>${pill(cv, cv ? t('cov') : t('sh') + ' ' + f(reserve - liquidNow))}</div></div></div>`;
  }
  const raw = allGoals();
  listed = [];
  goalRows = [];
  goals.slice().sort(goalOrder).forEach((x) => {
    if (x.everyYears) {
      o += recurringRow(x, r.res.filter((z) => z.g.series === x), listed.push(x) - 1);
      goalRows.push(x);
      return;
    }
    const y = r.res.find((z) => z.g === x);
    const pc = y && x.amount > 0 ? Math.min(100, (y.have / x.amount) * 100) : y?.ok ? 100 : 0;
    // The retirement goal is re-derived each render; map it back to its sheet row.
    const orig = x.retirement ? raw.find((g) => g.retirement)! : x;
    const i = listed.push(orig) - 1;
    goalRows.push(x);
    const date = new Date(x.year, (x.month || 1) - 1, 1).toLocaleDateString(locale(), { month: 'short', year: 'numeric' });
    o += `<div class="g" data-gd="${i}"><div class="gh"><div><b>${esc(goalName(x.name, x.nameHe))}</b>`
      + (orig.pending ? ` <span class="lbl">${t('ns')}</span> <button class="s" data-rm="${i}">${t('rm')}</button>` : '')
      + `<div class="lbl">${f(x.amount)} · ${date}${x.retirement ? ' · ' + t('age') + ' ' + inp('ra').value : ''}</div></div><div>`
      + (y ? pill(y.ok, y.ok ? t('on') : t('sh') + ' ' + f(y.short)) + (x.retirement ? '' : `<div class="lbl">${t('prj')} ${f(y.have)}</div>`) : '')
      + '</div></div>'
      + (x.retirement ? '' : `<label class="chk"><input type="checkbox" data-sp="${i}"${x.spend ? ' checked' : ''}>${t('spend')}</label>`)
      + `<div class="bar"><i style="width:${pc}%"></i></div></div>`;
  });
  $('gsT').textContent = t('goals') + ' (' + (goals.length + (reserve > 0 ? 1 : 0)) + ')';
  // Header: are all goals funded? (a recurring goal counts once)
  const short = new Set(r.res.filter((z) => !z.ok && !z.g.loan).map((z) => z.g.series ?? z.g)).size;
  $('gsK').innerHTML = goals.length ? (short ? pill(false, t('nShort', { n: short })) : pill(true, t('allOn'))) : '';
  $('goals').innerHTML = o || `<div class="lbl">${t('nog')}</div>`;
  const np = pending.length;
  $('sv').hidden = !np;
  $('sv').textContent = np === 1 ? t('save1') : t('saveN', { n: np });
}

function everyText(g: Goal): string {
  return (g.everyYears === 1 ? t('everyY') : t('everyN', { n: g.everyYears! })) + (g.untilYear ? ' ' + t('untilY', { y: g.untilYear }) : '');
}

/** One row for a recurring goal: next date, and whether every occurrence is funded. */
function recurringRow(x: Goal, zs: GoalResult[], i: number): string {
  const nOk = zs.filter((z) => z.ok).length;
  const bad = zs.find((z) => !z.ok);
  const next = zs[0];
  const first = new Date(x.year, (x.month || 1) - 1, 1).toLocaleDateString(locale(), { month: 'short', year: 'numeric' });
  const status = !zs.length ? '' : bad
    ? pill(false, `${t('shortIn', { y: bad.g.year })} ${f(bad.short)}`)
    : pill(true, t('on'));
  const pc = zs.length ? (nOk / zs.length) * 100 : 0;
  return `<div class="g" data-gd="${i}"><div class="gh"><div><b>${esc(goalName(x.name, x.nameHe))}</b>`
    + (x.pending ? ` <span class="lbl">${t('ns')}</span> <button class="s" data-rm="${i}">${t('rm')}</button>` : '')
    + `<div class="lbl">${f(x.amount)} ${everyText(x)} · ${t('fromL')} ${first}</div></div><div>${status}`
    + (zs.length ? `<div class="lbl">${t('nRec', { n: nOk, m: zs.length })}${next ? '' : ''}</div>` : '')
    + '</div></div>'
    + `<label class="chk"><input type="checkbox" data-sp="${i}"${x.spend ? ' checked' : ''}>${t('spend')}</label>`
    + `<div class="bar"><i style="width:${pc}%"></i></div></div>`;
}

// ---------- actions ----------

function addGoal(): void {
  const n = inp('gn').value.trim();
  const a = N('ga');
  const y = parseInt(inp('gy').value, 10);
  if (!n || a <= 0 || !(y >= start.year && y <= start.year + 60)) {
    $('gm').textContent = t('need', { y: start.year });
    return;
  }
  const every = Math.round(N('grp'));
  const until = parseInt(inp('gru').value, 10);
  if (every < 0 || (every > 0 && until && until < y)) {
    $('gm').textContent = t('needRep');
    return;
  }
  pending.push({
    name: n, amount: a, year: y, month: parseInt($<HTMLSelectElement>('gmo').value, 10) || 1, spend: inp('gsp').checked, retirement: false, pending: true,
    everyYears: every > 0 ? every : undefined, untilYear: every > 0 && until ? until : undefined,
  });
  $<HTMLSelectElement>('gmo').value = '1';
  inp('gn').value = inp('ga').value = inp('gy').value = inp('grp').value = inp('gru').value = '';
  $('gm').textContent = t('addedH');
  render();
}

async function withSave(btn: string, fn: (c: SheetsClient) => Promise<void>, okText: string, failSuffix = ''): Promise<void> {
  if (deps.demo()) {
    $('gm').textContent = t('demoNoSave');
    return;
  }
  const c = deps.client();
  if (!c || !data) return;
  inp(btn).disabled = true;
  $('gm').textContent = t('wr');
  try {
    await fn(c);
    $('gm').textContent = okText;
  } catch (e) {
    if (e instanceof SheetsError && e.code === 'auth') deps.onAuthError();
    $('gm').textContent = errorText(e) + failSuffix;
  }
  inp(btn).disabled = false;
}

function saveGoals(): Promise<void> {
  return withSave('sv', async (c) => {
    await appendGoals(c, data!.goals, pending);
    pending = [];
    await load();
  }, t('saved'), ' ' + t('chk'));
}

function saveRes(): Promise<void> {
  const v = N('rd');
  if (v < 0 || !data?.goals.reserveRow) return Promise.resolve();
  return withSave('rb', (c) => saveReserve(c, data!.goals, v), t('rsaved'));
}

function saveRet(): Promise<void> {
  return withSave('rb2', (c) => saveRetirement(c, data!.settings, N('ra'), N('al')), t('rsaved2'));
}

let timer: number | undefined;
function renderSoon(): void {
  clearTimeout(timer);
  timer = window.setTimeout(render, 150);
}

// ---------- detail popups ----------

/** The "no official return data" hint: the return (or part of it) is DEFAULT_FUND_RET. Not while official data is loading. */
const noOff = (x: { noRet?: boolean }) => (x.noRet && officialState !== 'loading' ? ` · <span class="bad">${t('noOff')}</span>` : '');
/** Left-to-right inside Hebrew text. */
const ltr = (s: string) => `⁦${s}⁩`;
const SRC = { avg5: 'srcAvg5', sheet: 'srcSheet', default: 'srcDef' } as const;
/** The return used, with its working: each track's % (and source) × share, or the single figure and its source. */
function retCalc(r: number, parts: RetPart[] | undefined, blankCell?: boolean, synthetic?: boolean): string {
  if (synthetic) return pct(r);
  if (!parts?.length) return ltr(pct(r)) + ` <span class="lbl">(${t(blankCell ? 'srcDef' : 'srcSheet')})</span>`;
  if (parts.length === 1) return ltr(pct(r)) + ` <span class="lbl">(${t(SRC[parts[0].src])})</span>`;
  const terms = parts.map((x) => `${pct(x.v)} <span class="lbl">(${t(SRC[x.src])})</span> × ${Math.round(x.w * 100)}%`);
  return ltr(terms.join(' + ') + ' = <b>' + pct(r) + '</b>');
}
/** The projection's yearly return: return × scenario factor − your fee. */
function effCalc(r: number, factor: number, fee: number, net: number): string {
  return ltr(`${pct(r)} × ${+factor.toFixed(3)} − ${pct(fee)} = <b>${pct(net)}</b>`);
}
const pct = (v: number | null | undefined, d = 2) => (v == null ? '–' : v.toFixed(d).replace(/\.?0+$/, '') + '%');
const row = (label: string, value: string) => `<div class="dr"><span>${label}</span><span>${value}</span></div>`;
const sec = (title: string) => `<div class="dsec">${title}</div>`;
const yn = (b: boolean) => (b ? t('yes') : t('no'));

export function openDialog(title: string, sub: string, body: string): void {
  $('dlg').classList.remove('tall');
  $('dlgT').textContent = title;
  $('dlgB').innerHTML = (sub ? `<p class="dsub">${sub}</p>` : '') + body;
  const d = $<HTMLDialogElement>('dlg');
  if (!d.open) d.showModal();
  $('dlgB').scrollTop = 0;
}

/** Value lines for a balance b with basis d, in display money. */
function valueLines(x: { b: number; d: number; h: Holding }, infl: number, p: Params): string {
  const tax = taxOf(x.h, x.b, x.d, p.cgTax, p.incomeTax);
  return row(t('dVal'), f(x.b / infl)) + row(t('dDep'), f(x.d / infl)) + row(t('dGain'), f((x.b - x.d) / infl))
    + row(t('dTax'), f(tax / infl)) + row(t('dPost'), f((x.b - tax) / infl));
}

function holdingDetails(x: Slot): void {
  if (!cache || !data) return;
  const { p } = cache;
  const h = x.h;
  const i = h.info;
  const inc = h.type === 'Stocks (unvested)' ? p.countUnvested : h.include;
  const scen = $<HTMLSelectElement>('sc').selectedOptions[0]?.textContent ?? '';
  const taxName = h.tax === 'capital_gain' ? t('taxCg') : h.tax === 'income' ? t('taxInc') : t('taxNone');
  let body = sec(t('dToday')) + valueLines({ b: h.value, d: h.deposited, h }, 1, p);
  if (curK > 0) {
    const infl = p.inflationOn ? Math.pow(1 + p.inflationRate, curK / 12) : 1;
    body += sec(t('dAt', { d: dateAt(curK, 'long') })) + valueLines(x, infl, p);
  }
  body += sec(t('dRT'))
    + row(t('dRet'), retCalc(h.ret, h.retParts, h.retBlank, h.synthetic)) + row(t('dEff', { s: scen }), effCalc(h.ret, p.returnFactor, h.feePct ?? 0, netReturn(h, p.returnFactor)))
    + row(t('dTaxT'), taxName) + row(t('dInTot'), yn(inc)) + row(t('dSpendable'), yn(inc && h.type !== 'Stocks (unvested)'));
  if (i) {
    body += sec(t('dSheet'));
    if (i.currency !== 'ILS') body += row(i.currency, `⁦${i.amount.toLocaleString('en-US')} ${t('dRate', { r: i.rate.toFixed(3) })}⁩`);
    if (i.fundNumber && (h.group === 'study_fund' || h.group === 'fund')) body += row(t('dFundNo'), esc(i.fundNumber));
    if (i.ticker) body += row(t('dTicker'), esc(i.ticker));
    if (i.quantity != null) body += row(t('dQty'), i.quantity.toLocaleString('en-US'));
    if (i.track) body += row(t('dTrack'), esc(i.track));
    if (i.style) body += row(t('dStyle'), esc(i.style));
    if (i.depositFeePct != null) body += row(t('dDepF'), pct(i.depositFeePct));
    if (i.managementFeePct != null) body += row(t('dMgmF'), pct(i.managementFeePct));
    body += costRows(i.expectedCost);
    if (i.lastUpdated) body += row(t('dUpd'), esc(i.lastUpdated));
  }
  if (i?.depositFeePct != null || i?.managementFeePct != null) body += `<div class="dnote">${t('dFeesN')}</div>`;
  if (h.synthetic) body += `<div class="dnote">${t('dSreN')}</div>`;
  if (h.type === 'Stocks (unvested)') body += `<div class="dnote">${t('dUnvN', { m: data.settings.vestEveryMonths })}</div>`;
  if (i?.notes) body += `<div class="dnote">${esc(i.notes)}</div>`;
  body += officialSection(h);
  // What can be added from here depends on the group.
  const g = h.group ?? 'fund';
  const real = !!h.id && !h.synthetic && !!h.info;
  const withDeposits = real && (g === 'fund' || g === 'trading') && !!data.deposits;
  const target = real && g === 'stocks' ? grantTarget(h) : null;
  if (withDeposits) body += depositsSection(h, data.deposits!);
  if (real && g === 'bank') body += valueSection(h);
  if (target && data.grants) body += grantsSection(target, data.grants);
  else if (target) body += `<div class="dnote">${t('grNoTab')}</div>`;
  const sub = [ty(h.type), h.vendor, h.owner].filter(Boolean).map(esc).join(' · ');
  if (!h.synthetic && h.row) body = `<div class="dlg-top"><button type="button" class="s" id="hEdit">✏️ ${t('edEdit')}</button></div>` + body;
  openDialog(h.synthetic ? t('sre') : h.name, sub, body);
  if (!h.synthetic && h.row) $('hEdit').addEventListener('click', () => holdingForm(h));
  if (withDeposits) $('dpS').addEventListener('click', () => addDeposit(h));
  if (real && g === 'bank') $('bvS').addEventListener('click', () => updateValue(h));
  if (target && data.grants) $('grS').addEventListener('click', () => addGrant(h, target));
}

// ---------- edit holdings (SPEC 12.19) ----------

const CURRENCIES = ['ILS', 'USD', 'EUR'];
const GROUP_KEYS = ['', 'study_fund', 'fund', 'trading', 'bank', 'stocks'];
const TAXES = ['none', 'capital_gain', 'income'];

function fieldInput(f: Field, v: string, locked: boolean): string {
  const id = 'hf_' + f.key;
  const dis = locked ? ' disabled' : '';
  const opt = (vals: string[], label: (x: string) => string) =>
    `<select id="${id}"${dis}>${vals.map((x) => `<option value="${esc(x)}"${x === v ? ' selected' : ''}>${esc(label(x))}</option>`).join('')}</select>`;
  let input: string;
  if (f.kind === 'type') input = opt(HOLDING_TYPES, ty);
  else if (f.kind === 'currency') input = opt(CURRENCIES, (x) => x);
  else if (f.kind === 'group') input = opt(GROUP_KEYS, (x) => (x ? t(('grp_' + x) as 'grp_fund') : t('edAuto')));
  else if (f.kind === 'tax') input = opt(TAXES, (x) => t(x === 'capital_gain' ? 'taxCg' : x === 'income' ? 'taxInc' : 'taxNone'));
  else if (f.kind === 'bool') input = `<label class="dpck"><input type="checkbox" id="${id}"${v === '' || v === '1' || v === 'true' ? ' checked' : ''}${dis}> ${t('yes')}</label>`;
  else input = `<input type="${f.kind === 'num' ? 'number' : 'text'}" id="${id}" value="${esc(v)}"${f.kind === 'num' ? ' inputmode="decimal" step="any"' : ''}${dis}>`;
  return `<label for="${id}">${t(('hf_' + f.key) as 'hf_name')}${f.required ? ' *' : ''}${locked ? ` <span class="lbl">${t('edFormula')}</span>` : ''}</label>${input}`;
}

/** Add (h = null) or edit a holding: main fields first, the rest under "More fields". */
async function holdingForm(h: Holding | null): Promise<void> {
  if (!data) return;
  const header = data.headers.holdings;
  const raw = h?.row ? data.holdingsRows[h.row - 1] ?? [] : [];
  const val = (k: string) => {
    const i = header.indexOf(k);
    const v = i >= 0 ? raw[i] : undefined;
    return v == null ? '' : String(v);
  };
  openDialog(h ? t('edTitle', { n: h.name }) : t('edAddT'), '', `<div class="dnote">${t('loading')}</div>`);
  let locked = new Set<string>();
  const c = deps.client();
  if (h?.row && c && !deps.demo()) {
    try {
      locked = await formulaKeys(c, data, h.row);
    } catch (e) {
      $('dlgB').innerHTML = `<div class="dnote bad">${esc(errorText(e))}</div>`;
      return;
    }
  }
  const shown = HOLDING_FIELDS.filter((f) => header.includes(f.key));
  const missing = HOLDING_FIELDS.filter((f) => f.required && !header.includes(f.key)).map((f) => f.key);
  const init = (f: Field) => (h ? val(f.key) : f.key === 'currency' ? 'ILS' : f.key === 'type' ? 'Investment fund' : f.key === 'include_in_total' ? '1' : '');
  const box = (fs: Field[]) => fs.map((f) => `<div>${fieldInput(f, init(f), locked.has(f.key))}</div>`).join('');
  $('dlgB').innerHTML = (missing.length ? `<div class="dnote bad">${t('eCol', { c: missing.join(', '), t: 'Holdings' })}</div>` : '')
    + `<div class="hform">${box(shown.filter((f) => f.main))}</div>`
    + `<details class="dpl"><summary>${t('edMore')}</summary><div class="hform">${box(shown.filter((f) => !f.main))}</div></details>`
    + (locked.size ? `<div class="dnote">${t('edFormulaN')}</div>` : '')
    + `<div class="dlg-btns"><button type="button" id="hfSave"${missing.length ? ' disabled' : ''}>${t('edSave')}</button><button type="button" class="s" id="hfCancel">${t('edCancel')}</button></div>`
    + (h ? `<div class="dlg-btns"><button type="button" class="s bad" id="hfRemove">${t('edRemove')}</button></div>` : '')
    + `<div class="dnote" id="hfMsg" aria-live="polite"></div>`;
  $('dlgB').scrollTop = 0;
  // A new holding's tax type follows its type until the user picks one.
  if (!h && header.includes('tax_type')) {
    const sync = () => ($<HTMLSelectElement>('hf_tax_type').value = defaultTax($<HTMLSelectElement>('hf_type').value));
    sync();
    $('hf_type').addEventListener('change', sync);
  }
  $('hfCancel').addEventListener('click', () => (h ? reopenHolding(h.id) : $<HTMLDialogElement>('dlg').close()));
  $('hfSave').addEventListener('click', () => {
    const values: Record<string, string> = {};
    for (const f of shown) {
      if (locked.has(f.key)) continue;
      const e = $<HTMLInputElement>('hf_' + f.key);
      values[f.key] = f.kind === 'bool' ? (e.checked ? '1' : '0') : e.value;
    }
    const bad = shown.find((f) => f.required && !locked.has(f.key) && !values[f.key].trim());
    if (bad) {
      $('hfMsg').textContent = t('edNeed', { f: t(('hf_' + bad.key) as 'hf_name') });
      return;
    }
    void formSave('hfSave', 'hfMsg', async (cl) => {
      const id = h ? (await saveHolding(cl, data!, h, values), h.id) : await addHolding(cl, data!, values);
      return id ?? null;
    });
  });
  if (h)
    $('hfRemove').addEventListener('click', () => {
      if (!confirm(t('edRemoveQ', { n: h.name }))) return;
      void formSave('hfRemove', 'hfMsg', async (cl) => {
        await removeHolding(cl, data!, h);
        return null;
      });
    });
}

/** Runs a write from a form, reloads the sheet, and reopens the holding (or closes the window). */
async function formSave(btn: string, msgId: string, fn: (c: SheetsClient) => Promise<string | null>): Promise<void> {
  if (deps.demo()) {
    $(msgId).textContent = t('demoNoSave');
    return;
  }
  const c = deps.client();
  if (!c || !data) return;
  inp(btn).disabled = true;
  $(msgId).textContent = t('wr');
  try {
    const id = await fn(c);
    await load();
    if (id) reopenHolding(id, t('edSaved'));
    else $<HTMLDialogElement>('dlg').close();
  } catch (e) {
    if (e instanceof SheetsError && e.code === 'auth') deps.onAuthError();
    $(msgId).textContent = errorText(e);
    inp(btn).disabled = false;
  }
}

function reopenHolding(id: string | undefined, note?: string): void {
  const x = holdRows.find((s) => s.h.id === id);
  if (!x) return $<HTMLDialogElement>('dlg').close();
  holdingDetails(x);
  if (note) $('dlgB').insertAdjacentHTML('afterbegin', `<div class="dnote ok">${esc(note)}</div>`);
}

/** Grants go to the unvested holding with the same ticker, if there is one. */
function grantTarget(h: Holding): Holding {
  if (h.type === 'Stocks (unvested)' || !data) return h;
  return data.holdings.find((x) => x.type === 'Stocks (unvested)' && x.info?.ticker === h.info?.ticker && x.id) ?? h;
}

/** Shows `msg`, runs the write, reloads and reopens this holding's popup. */
async function popupSave(h: Holding, btn: string, msgId: string, fn: (c: SheetsClient) => Promise<void>, okText: string): Promise<void> {
  if (deps.demo()) {
    $(msgId).textContent = t('demoNoSave');
    return;
  }
  const c = deps.client();
  if (!c || !data) return;
  inp(btn).disabled = true;
  $(msgId).textContent = t('wr');
  try {
    await fn(c);
    await load();
    const again = holdRows.find((x) => x.h.id === h.id);
    if (again && $<HTMLDialogElement>('dlg').open) holdingDetails(again);
    $(msgId).textContent = okText;
  } catch (e) {
    if (e instanceof SheetsError && e.code === 'auth') deps.onAuthError();
    $(msgId).textContent = errorText(e);
    inp(btn).disabled = false;
  }
}

/** Bank account: set today's balance. */
function valueSection(h: Holding): string {
  const cur = esc(h.info!.currency);
  return `<div class="dpf"><div class="dsec">${t('bvT')}</div>`
    + `<label>${t('bvAmt', { c: cur })}<input type="number" id="bvA" inputmode="decimal" step="any" value="${h.info!.amount}"></label>`
    + `<button id="bvS">${t('bvSave')}</button><div class="dnote" id="bvM" aria-live="polite"></div></div>`;
}

function updateValue(h: Holding): Promise<void> {
  const v = parseFloat(inp('bvA').value);
  if (!(v >= 0)) {
    $('bvM').textContent = t('bvNeed');
    return Promise.resolve();
  }
  return popupSave(h, 'bvS', 'bvM', (c) => saveValue(c, data!, h, v), t('bvSaved'));
}

/** Share grants into `target` (the unvested holding) and a form to add one. */
function grantsSection(target: Holding, all: Grant[]): string {
  const gs = all.filter((g) => g.holdingId === target.id);
  let body = sec(t('grT'));
  if (gs.length) {
    body += row(t('grSum', { n: gs.length }), gs.reduce((a, g) => a + g.shares, 0).toLocaleString('en-US'));
    body += `<details class="dpl"><summary>${t('grList')}</summary>`
      + gs.slice().reverse().map((g) => row(dayText(g.date) + (g.notes ? ` · ${esc(g.notes)}` : ''), g.shares.toLocaleString('en-US'))).join('')
      + '</details>';
  } else body += `<div class="dnote">${t('grNone')}</div>`;
  body += `<div class="dpf"><div class="dsec">${t('grAdd')}</div>`
    + `<label>${t('dpDate')}<input type="date" id="grD" value="${isoDate(new Date())}"></label>`
    + `<label>${t('grShares')}<input type="number" id="grN" inputmode="numeric" step="1" min="1"></label>`
    + `<label>${t('dpNote')}<input type="text" id="grO" maxlength="200"></label>`
    + `<div class="dnote">${t('grTo', { h: esc(target.name), q: (target.info?.quantity ?? 0).toLocaleString('en-US') })}</div>`
    + `<button id="grS">${t('grSave')}</button><div class="dnote" id="grM" aria-live="polite"></div></div>`;
  return body;
}

function addGrant(h: Holding, target: Holding): Promise<void> {
  const date = inp('grD').value;
  const shares = Math.round(parseFloat(inp('grN').value));
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !(shares > 0)) {
    $('grM').textContent = t('grNeed');
    return Promise.resolve();
  }
  return popupSave(h, 'grS', 'grM', (c) => saveGrant(c, data!, target, { date, shares, notes: inp('grO').value.trim() }), t('grSaved'));
}



/**
 * The return as a pill on its own line under the name, greener the higher, redder the lower:
 * your own return from your deposits (per year, or since buying when under a year), else the
 * official 5-year average; none for cash.
 */
function retPill(h: Holding): string {
  if (h.synthetic) return '';
  const ds = h.id && data?.deposits ? data.deposits.filter((d) => d.holdingId === h.id) : [];
  return pillHtml(returnBadge(h.type, ds, h.info?.amount ?? 0, new Date(), officialBest(h.official ?? [])));
}

/** A pension fund's pill: its official figure (pension funds have no deposits in the sheet). */
function pensionPill(fd: PensionFund): string {
  return pillHtml(returnBadge('Pension', [], fd.balance, new Date(), officialBest(fd.official ?? [])));
}

function pillHtml(b: ReturnBadge | null): string {
  if (!b) return '';
  const p = b.pct;
  // Strength 0.15–1: full green at +15% or more, full red at −10% or less.
  const k = Math.min(1, Math.max(0.15, p >= 0 ? p / 15 : -p / 10));
  const cls = (p >= 0 ? 'up' : 'down') + (k >= 0.55 ? ' strong' : '') + (b.kind === 'official' ? ' off' : '');
  const num = `${p >= 0 ? '+' : '−'}${Math.abs(p).toFixed(1)}%`;
  const tail = b.kind === 'since'
    ? ` <span class="rps">${t('rpSince', { m: new Date(b.since + 'T00:00:00').toLocaleDateString(locale(), { month: 'short' }) })}</span>`
    : b.kind === 'official' ? ` <span class="rps">${t(b.period === 'avg5' ? 'rp5y' : b.period === 'avg3' ? 'rp3y' : 'rpYtd')}</span>` : '';
  const tip = b.kind === 'official' ? t('rpTo', { p: t(b.period === 'avg5' ? 'rpP5' : b.period === 'avg3' ? 'rpP3' : 'rpPy') }) : t(b.kind === 'year' ? 'rpT' : 'rpTs');
  return `<div class="rpl"><span class="rp ${cls}" data-rk="${b.kind}" style="--k:${k.toFixed(2)}" title="${esc(tip)}">${num}${tail}</span></div>`;
}

const isoDate = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const dayText = (iso: string) => new Date(iso + 'T00:00:00').toLocaleDateString(locale(), { day: 'numeric', month: 'short', year: 'numeric' });

/** The holding's deposits from the Deposits tab, the return they imply, and a form to add one. */
function depositsSection(h: Holding, all: Deposit[]): string {
  const ds = all.filter((d) => d.holdingId === h.id);
  const cur = h.info?.currency ?? 'ILS';
  const money = (v: number) => (cur === 'ILS' ? f(v) : `⁦${v.toLocaleString('en-US')} ${esc(cur)}⁩`);
  let body = sec(t('dpT'));
  if (ds.length) {
    const sum = ds.reduce((a, d) => a + d.amount, 0);
    body += row(t('dpSum', { n: ds.length }), money(sum));
    if (ds.length > 1) body += row(t('dpRange'), `${dayText(ds[0].date)} – ${dayText(ds[ds.length - 1].date)}`);
    const r = impliedReturn(ds, h.info?.amount ?? h.value / (h.info?.rate || 1), new Date());
    if (r != null) body += row(t('dpRet'), pct(r * 100, 1)) + row(t('dpRet5'), pct(h.ret));
    body += `<details class="dpl"><summary>${t('dpList')}</summary>`
      + ds.slice().reverse().map((d) => row(dayText(d.date) + (d.notes ? ` · ${esc(d.notes)}` : ''), money(d.amount))).join('')
      + '</details>';
    if (r != null) body += `<div class="dnote">${t('dpRetN')}</div>`;
  } else body += `<div class="dnote">${t('dpNone')}</div>`;
  body += `<div class="dpf"><div class="dsec">${t('dpAdd')}</div>`
    + `<label>${t('dpDate')}<input type="date" id="dpD" value="${isoDate(new Date())}"></label>`
    + `<label>${t('dpAmt', { c: esc(cur) })}<input type="number" id="dpA" inputmode="decimal" step="any"></label>`
    + `<label>${t('dpNote')}<input type="text" id="dpN" maxlength="200"></label>`
    + `<label class="dpck"><input type="checkbox" id="dpV" checked> ${t('dpVal')}</label>`
    + `<button id="dpS">${t('dpSave')}</button><div class="dnote" id="dpM" aria-live="polite"></div></div>`;
  return body;
}

function addDeposit(h: Holding): Promise<void> {
  const date = inp('dpD').value;
  const amount = parseFloat(inp('dpA').value);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !amount) {
    $('dpM').textContent = t('dpNeed');
    return Promise.resolve();
  }
  const add = inp('dpV').checked;
  return popupSave(h, 'dpS', 'dpM', (c) => saveDeposit(c, data!, h, { date, amount, notes: inp('dpN').value.trim() }, add), t('dpSaved'));
}

function pensionDetails(idx: number): void {
  if (!data || !cache) return;
  const fd = data.pension[idx];
  const bs = pensionBalances[idx];
  const S = data.settings;
  const w = whatIf();
  let body = sec(t('dToday')) + row(t('dBal'), f(fd.balance)) + row(t('dMDep'), f(fd.monthlyDeposit))
    + row(t('dDepF'), pct(fd.depositFeePct)) + row(t('dAccF'), pct(fd.accumulationFeePct)) + row(t('dYRet'), retCalc(fd.returnPct, fd.retParts, fd.returnBlank))
    + costRows(fd.expectedCost)
    + row(t('dCoef'), String(fd.coefficient)) + row(t('dStops'), yn(fd.stopsAtEarlyRetirement));
  if (fd.fundNumber && fundIds(fd.fundNumber).length) body += tracksSection({ db: 'pensia', official: fd.official, ret: fd.returnPct, retSheet: fd.returnSheet, blank: fd.returnBlank, feeYours: fd.accumulationFeePct, feeLabel: 'ofFeeP' });
  if (bs) {
    const kEnd = bs.length - 1;
    const inf = (k: number) => (w.inflationOn ? Math.pow(1 + w.inflationRatePct / 100, k / 12) : 1);
    if (curK > 0 && curK < kEnd) body += sec(t('dAt', { d: dateAt(curK, 'long') })) + row(t('dBal'), f(bs[curK] / inf(curK)));
    body += sec(t('dAtPen', { a: S.pensionStartAge })) + row(t('dBal'), f(bs[kEnd] / inf(kEnd))) + row(t('dMPen'), f(bs[kEnd] / fd.coefficient / inf(kEnd)));
  }
  body += `<div class="dnote">${t('dPenN')}</div>`;
  openDialog(fd.name, [ty('Pension'), fd.owner].filter(Boolean).map(esc).join(' · '), body);
}

function recurringDetails(g: Goal): void {
  if (!cache) return;
  const zs = cache.r.res.filter((z) => z.g.series === g);
  let body = row(t('dAmt'), f(g.amount)) + row(t('dRepeat'), everyText(g)) + row(t('dSpendQ'), yn(g.spend))
    + row(t('dStatus'), t('nRec', { n: zs.filter((z) => z.ok).length, m: zs.length }));
  body += sec(t('dOcc'));
  for (const z of zs) {
    const d = new Date(z.g.year, (z.g.month || 1) - 1, 1).toLocaleDateString(locale(), { month: 'short', year: 'numeric' });
    body += row(d, z.ok ? `<span class="ok">${t('on')}</span>` : `<span class="bad">${t('sh')} ${f(z.short)}</span>`);
  }
  if (!zs.length) body += `<div class="dnote">${t('dNoOcc')}</div>`;
  body += `<div class="dnote">${t('dRecN')}</div>`;
  if (g.description) body += `<div class="dnote">${esc(g.description)}</div>`;
  if (g.notes) body += `<div class="dnote">${esc(g.notes)}</div>`;
  openDialog(goalName(g.name, g.nameHe), g.pending ? t('ns') : '', body);
}

function loanDetails(i: number): void {
  if (!data || !cache) return;
  const l: Loan = data.loans[i];
  const z = cache.r.res.find((x) => x.g.loan === l);
  const p = cache.p;
  const inst = l.kind === 'installments';
  let body = row(t('lnKind'), inst ? t('lnInst') : t('lnLump')) + row(t('lnOwed'), f(l.balance)) + row(t('lnRate'), pct(l.ratePct));
  if (inst) {
    body += row(t('lnPay'), f(l.monthlyPayment));
    const m = loanMonths(l);
    if (m != null) body += row(t('lnPaidOff'), dateAt(m) + ' · ' + t('inT') + ' ' + dur(m));
  } else body += row(t('lnDue'), new Date(l.year, l.month - 1, 1).toLocaleDateString(locale(), { day: 'numeric', month: 'long', year: 'numeric' }));
  if (curK > 0) {
    const infl = p.inflationOn ? Math.pow(1 + p.inflationRate, curK / 12) : 1;
    body += row(t('lnAt', { d: dateAt(curK, 'long') }), f((cache.snaps[curK].D[i] ?? 0) / infl));
  }
  if (z) body += row(t('dStatus'), z.ok ? `<span class="ok">${t('on')}</span>` : `<span class="bad">${t('sh')} ${f(z.short)}</span>`);
  if (inst && loanMonths(l) == null) body += `<div class="dnote bad">${t('lnNever')}</div>`;
  body += `<div class="dnote">${t('lnN')}</div>`;
  if (l.notes) body += `<div class="dnote">${esc(l.notes)}</div>`;
  openDialog(l.name, [ty('Loan'), l.owner].filter(Boolean).map(esc).join(' · '), body);
}

function goalDetails(g: Goal): void {
  if (!cache) return;
  if (g.everyYears) return recurringDetails(g);
  const z = cache.r.res.find((x) => x.g === g);
  const status = z ? `<span class="${z.ok ? 'ok' : 'bad'}">${z.ok ? t('on') : t('sh')}</span>` : '–';
  let body = '';
  if (g.retirement) {
    const years = Math.max(0, (g.endYear ?? g.year) - g.year + 1);
    body += row(t('dFrom'), dateAt(stepOf(start, g.year, 0))) + row(t('dUntil'), String(g.endYear ?? g.year)) + row(t('dYears'), String(years))
      + row(t('dMonthly'), f(g.monthly ?? 0)) + row(t('dTotal'), f(g.amount)) + row(t('dStatus'), status);
    if (z && !z.ok) body += row(t('dShortBy'), f(z.short));
    body += `<div class="dnote">${t('dRetN')}</div>`;
  } else {
    const due = stepOf(start, g.year, (g.month || 1) - 1);
    body += row(t('dAmt'), f(g.amount)) + row(t('dDue'), new Date(g.year, (g.month || 1) - 1, 1).toLocaleDateString(locale(), { day: 'numeric', month: 'long', year: 'numeric' }))
      + row(t('dLeft'), dur(Math.max(0, due))) + row(t('dSpendQ'), yn(g.spend)) + row(t('dStatus'), status);
    if (z) body += row(t('dHave'), f(z.have)) + (z.ok ? '' : row(t('dShortBy'), f(z.short)));
    if (g.priority != null) body += row(t('dPrio'), String(g.priority));
    body += `<div class="dnote">${t('dGoalN')}</div>`;
    if (g.description) body += `<div class="dnote">${esc(g.description)}</div>`;
    if (g.notes) body += `<div class="dnote">${esc(g.notes)}</div>`;
  }
  openDialog(goalName(g.name, g.nameHe), g.pending ? t('ns') : '', body);
}

function reserveDetails(): void {
  if (!data || !cache) return;
  const reserve = whatIf().reserve;
  const lq = today(data.holdings, cache.p).liquidPostTax;
  const cv = lq >= reserve;
  const body = row(t('dAmt'), f(reserve)) + row(t('dLiqNow'), f(lq))
    + row(t('dStatus'), `<span class="${cv ? 'ok' : 'bad'}">${cv ? t('cov') : t('sh') + ' ' + f(reserve - lq)}</span>`)
    + `<div class="dnote">${t('dResN')}</div>`;
  openDialog(t('rdf'), '', body);
}

/** Taps on a row (not on its checkbox or buttons) open its details. */
function rowTap(e: Event): HTMLElement | null {
  const el = e.target as HTMLElement;
  if (el.closest('input, button, label, a')) return null;
  return el.closest<HTMLElement>('.g');
}

// ---------- inflation bar ----------

function inflationOn(): boolean {
  return $('infl').getAttribute('aria-pressed') === 'true';
}

/** Switches inflation on or off (a what-if: never saved) and redraws. */
function setInflation(on: boolean, redraw = true): void {
  $('infl').setAttribute('aria-pressed', String(on));
  inflationBar();
  if (redraw) render();
}

/** Turning inflation off: explain why it misleads, and only switch after a second tap. */
function askInflationOff(): void {
  const r = N('ir');
  const y = (start?.year ?? new Date().getFullYear()) + 25;
  const a = f(100000 / Math.pow(1 + r / 100, 25));
  openDialog(t('ioffT'), '', `<p>${t('ioff1', { r: String(Math.round(r * 10) / 10), y, a })}</p><ul class="hwl"><li>${t('ioff2')}</li><li>${t('ioff3')}</li><li>${t('ioff4')}</li></ul>`
    + `<div class="dlg-btns"><button type="button" id="ioffKeep">${t('ioffKeep')}</button><button type="button" class="s" id="ioffGo">${t('ioffGo')}</button></div>`);
  const close = () => $<HTMLDialogElement>('dlg').close();
  $('ioffKeep').addEventListener('click', close);
  $('ioffGo').addEventListener('click', () => {
    close();
    setInflation(false);
  });
}

/** Off: a yellow warning that the real picture is worse. On: a calm note. */
function inflationBar(): void {
  const on = inflationOn();
  const r = N('ir');
  const y = (start?.year ?? new Date().getFullYear()) + 10;
  const pctTxt = String(Math.round(r * 10) / 10);
  $('inflBar').classList.toggle('warn', !on);
  $('inflIc').textContent = on ? '✓' : '!';
  // Title only: the 🤔 next to it explains the details.
  $('inflTxt').innerHTML = `<b>${on ? t('inflOnT') : t('inflOffT')}</b>`;
  $('inflBar').title = on ? t('inflOnN', { r: pctTxt }) : t('inflOffN', { r: pctTxt, y, a: f(100000 / Math.pow(1 + r / 100, 10)) });
  $('infl').textContent = on ? t('inflOffBtn') : t('inflOnBtn');
}

/** "How it works": the basics in a few lines, with a link to the full guide in the current language. */
/** How it works. `back` (from the About menu) adds a button back to it. */
export function showHelp(back?: () => void): void {
  const li = (...k: Parameters<typeof t>[0][]) => `<ul class="hwl">${k.map((x) => `<li>${t(x)}</li>`).join('')}</ul>`;
  const body = `<p class="dsub" style="font-size:14px;color:var(--tx)">${t('hwIntro')}</p>`
    + sec(t('hwFill')) + li('hw1', 'hw2', 'hw3', 'hw4')
    + sec(t('hwCalc')) + li('hw5', 'hw6', 'hw7')
    + sec(t('hwTip')) + li('hw10', 'hw8', 'hw9')
    + (back ? `<button type="button" class="s abback" id="abBack">‹ ${t('abT')}</button>` : '');
  openDialog(t('hwT'), '', body);
  if (back) $('abBack').addEventListener('click', back);
}

/**
 * The handover file, to give to an AI assistant: it's built into the app, so it can be copied,
 * shared as a file (the phone's share sheet) or downloaded, with nothing to fetch.
 */
function showHandover(back: () => void): void {
  const text = handoverText(handoverMd);
  const file = new File([text], 'HANDOVER.md', { type: 'text/markdown' });
  const canShare = typeof navigator.canShare === 'function' && navigator.canShare({ files: [file] });
  openDialog(t('hoT'), t('hoSize', { k: Math.round(text.length / 1024) }),
    `<div class="dnote" style="color:var(--tx)">${t('hoN')}</div>`
    + `<div class="hobtns"><button type="button" id="hoCopy">${t('hoCopy')}</button>`
    + (canShare ? `<button type="button" class="s" id="hoShare">${t('hoShare')}</button>` : '')
    + `<button type="button" class="s" id="hoDl">${t('hoDl')}</button></div>`
    + `<div class="dnote" id="hoMsg" aria-live="polite"></div>`
    + `<button type="button" class="s abback" id="abBack">‹ ${t('abT')}</button>`);
  $('abBack').addEventListener('click', back);
  $('hoCopy').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(text);
      $('hoMsg').textContent = t('hoCopied');
    } catch {
      $('hoMsg').textContent = t('hoCopyFail');
    }
  });
  if (canShare)
    $('hoShare').addEventListener('click', () => {
      // Cancelling the share sheet rejects; that's not an error worth showing.
      navigator.share({ files: [file], title: 'HANDOVER.md' }).catch(() => undefined);
    });
  $('hoDl').addEventListener('click', () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(file);
    a.download = 'HANDOVER.md';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  });
}

/** One entry of the About menu: a document, an action, or a link. */
interface AboutItem {
  icon: string;
  title: Parameters<typeof t>[0];
  sub: Parameters<typeof t>[0];
  more: Parameters<typeof t>[0];
  href?: string | null;
  run?: () => void;
}

/**
 * The About menu (top bar): how it works, the guides in the repository (in Hebrew where there is
 * a Hebrew version), and feedback. Each entry has a line under it and a 🤔 with more.
 */
export function showAbout(o: { feedback: string | null; version: string }): void {
  const he = document.documentElement.lang === 'he';
  const again = () => showAbout(o);
  const items: AboutItem[] = [
    { icon: '💡', title: 'abHow', sub: 'abHowS', more: 'abHowM', run: () => showHelp(again) },
    { icon: '🚀', title: 'abStart', sub: 'abStartS', more: 'abStartM', href: docsUrl(he ? 'START.he.md' : 'START.md') },
    { icon: '📖', title: 'abGuide', sub: 'abGuideS', more: 'abGuideM', href: docsUrl(he ? 'MANUAL.he.md' : 'MANUAL.md') },
    { icon: '🧾', title: 'abTax', sub: 'abTaxS', more: 'abTaxM', href: docsUrl(he ? 'TAXES.he.md' : 'TAXES.md') },
    { icon: '📘', title: 'abReadme', sub: 'abReadmeS', more: 'abReadmeM', href: repoUrl(he ? 'README.he.md' : 'README.md') },
    { icon: '🤝', title: 'abHand', sub: 'abHandS', more: 'abHandM', run: () => showHandover(again) },
    { icon: '📐', title: 'abSpec', sub: 'abSpecS', more: 'abSpecM', href: docsUrl('SPEC.md') },
    { icon: '✉️', title: 'abFb', sub: 'abFbS', more: 'abFbM', href: o.feedback },
  ];
  // Documents live in the repository the site is published from: off GitHub Pages they have no link.
  const shown = items.filter((x) => x.run || x.href);
  const hidden = items.length - shown.length;
  const body = `<div class="ablist">`
    + shown.map((x, i) => {
      const inner = `<span class="abi" aria-hidden="true">${x.icon}</span><span class="abtx"><b>${t(x.title)}</b><span class="lbl">${t(x.sub)}</span></span>${x.href ? '<span class="abgo ext" aria-hidden="true">↗</span>' : '<span class="abgo" aria-hidden="true">›</span>'}`;
      const main = x.href
        ? `<a class="abmain" data-ab="${i}" href="${esc(x.href)}"${x.href.startsWith('mailto:') ? '' : ' target="_blank" rel="noopener"'}>${inner}</a>`
        : `<button type="button" class="abmain" data-ab="${i}">${inner}</button>`;
      return `<div class="abrow">${main}<button type="button" class="hq" data-abq="${i}" aria-expanded="false" aria-label="${esc(t('abMore'))}">🤔</button></div><div class="abmore" id="abm${i}" hidden>${t(x.more)}</div>`;
    }).join('')
    + `</div>`
    + (hidden ? `<div class="dnote">${t('abOff')}</div>` : '')
    + `<div class="abver">${t('title')} v${esc(o.version)}</div>`;
  openDialog(t('abT'), '', body);
  $('dlgB').querySelectorAll<HTMLButtonElement>('button[data-ab]').forEach((b) => b.addEventListener('click', () => shown[Number(b.dataset.ab)].run?.()));
  $('dlgB').querySelectorAll<HTMLButtonElement>('[data-abq]').forEach((b) =>
    b.addEventListener('click', () => {
      const m = $('abm' + b.dataset.abq);
      m.hidden = !m.hidden;
      b.setAttribute('aria-expanded', String(!m.hidden));
    }),
  );
}

/** The "?" next to the inflation switch: what it does, with examples at the current rate. */
function inflationHelp(): void {
  const w = whatIf();
  const r = w.inflationRatePct;
  const y = start.year + 10;
  const factor = Math.pow(1 + r / 100, 10);
  const pctTxt = String(Math.round(r * 10) / 10);
  const body = `<p class="dsub">${t('ihNow', { s: w.inflationOn ? t('ihStOn') : t('ihStOff') })}</p>`
    + `<div class="dnote" style="color:var(--tx)">${t('ihOff', { y })}</div>`
    + `<div class="dnote" style="color:var(--tx)">${t('ihOn')}</div>`
    + `<div class="dex">${t('ihEx', { r: pctTxt, y, a: f(100000 / factor), b: f(100000 * factor) })}</div>`
    + `<div class="dnote">${t('ihEff')}</div>`
    + `<div class="dnote">${t('ihRate', { r: pctTxt })}</div>`;
  openDialog(t('ihT'), '', body);
}

export function initApp(d: AppDeps): void {
  deps = d;
  ['sc', 'uv'].forEach((i) => $(i).addEventListener('change', render));
  $('infl').addEventListener('click', () => (inflationOn() ? askInflationOff() : setInflation(true)));
  ['ms', 'fc', 'gr', 'ir', 'cg', 'it', 'rd', 'ra', 'al', 'pg', 'pt', 'po'].forEach((i) => $(i).addEventListener('input', renderSoon));
  $('tm').addEventListener('input', tmView);
  $('inflHelp').addEventListener('click', inflationHelp);
  $('gb').addEventListener('click', addGoal);
  $('sv').addEventListener('click', saveGoals);
  $('grv').addEventListener('click', () => goalsReview());
  initFeeCheck();
  initTools();
  $('eggBtn').addEventListener('click', () => showEggs(openDialog));
  initBackups({ client: () => deps.client(), demo: () => deps.demo(), openDialog: (a, b, c) => openDialog(a, b, c), connectDrive: () => deps.connectDrive(), openSheet: (id, nick) => deps.openSheet(id, nick), reload: () => load() }, __APP_VERSION__);
  $('rb').addEventListener('click', saveRes);
  $('rb2').addEventListener('click', saveRet);
  $('reload').addEventListener('click', load);
  $('goals').addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('[data-rm]');
    if (!b) return;
    const g = listed[parseInt(b.dataset.rm!, 10)];
    pending = pending.filter((x) => x !== g);
    render();
  });
  // 🤔 buttons sit inside panel headers: show help without opening or closing the panel.
  document.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('.hq[data-help]');
    if (!b) return;
    e.preventDefault();
    e.stopPropagation();
    panelHelp(b.dataset.help!);
  }, true);
  $('hAdd').addEventListener('click', () => holdingForm(null));
  $('dlImp').addEventListener('click', () => $<HTMLInputElement>('dlFile').click());
  $('dlFile').addEventListener('change', () => {
    const fl = $<HTMLInputElement>('dlFile');
    const files = [...(fl.files ?? [])];
    fl.value = '';
    if (files.length) void deltaImport(files);
  });
  $('ofc').addEventListener('click', (e) => {
    const tg = e.target as Element;
    const b = tg.closest<HTMLElement>('[data-ofp]');
    if (b) {
      set(KEYS.ofcPeriod, b.dataset.ofp!);
      officialChart();
      return;
    }
    if (tg.closest('[data-ofgo]')) return markSelected(true);
    const c = tg.closest<SVGGElement>('[data-oh]');
    if (!c) return;
    // Tap a column to pick it, tap it again to clear.
    ofcSel = ofcSel === c.dataset.oh ? null : c.dataset.oh!;
    officialChart();
  });
  $('ofc').addEventListener('keydown', (e) => {
    const c = (e.target as Element).closest?.<SVGGElement>('[data-oh]');
    if (c && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      c.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    }
  });
  // Forget the open groups an older version remembered.
  remove(KEYS.holdOpen);
  $('hl').addEventListener('click', (e) => {
    const r = rowTap(e);
    if (r?.dataset.h) holdingDetails(holdRows[parseInt(r.dataset.h, 10)]);
    else if (r?.dataset.pf) pensionDetails(parseInt(r.dataset.pf, 10));
  });
  $('lnl').addEventListener('click', (e) => {
    const r = rowTap(e);
    if (r?.dataset.ln) loanDetails(parseInt(r.dataset.ln, 10));
  });
  $('goals').addEventListener('click', (e) => {
    const r = rowTap(e);
    if (r?.dataset.gd) goalDetails(goalRows[parseInt(r.dataset.gd, 10)]);
    else if (r?.dataset.res) reserveDetails();
  });
  const dlg = $<HTMLDialogElement>('dlg');
  $('dlgX').addEventListener('click', () => dlg.close());
  // When a popup closes, the browser puts focus back on what opened it, and iOS
  // outlines it in blue. After a tap (not the keyboard), drop that focus instead.
  let byPointer = false;
  document.addEventListener('pointerdown', () => (byPointer = true), true);
  document.addEventListener('keydown', () => (byPointer = false), true);
  dlg.addEventListener('close', () => {
    if (byPointer) (document.activeElement as HTMLElement | null)?.blur?.();
  });
  // Tap outside the box (on the backdrop) closes it.
  dlg.addEventListener('click', (e) => {
    const b = dlg.getBoundingClientRect();
    const ev = e as MouseEvent;
    if (e.target === dlg && (ev.clientX < b.left || ev.clientX > b.right || ev.clientY < b.top || ev.clientY > b.bottom)) dlg.close();
  });
  $('goals').addEventListener('change', (e) => {
    const c = e.target as HTMLInputElement;
    if (!c.dataset.sp) return;
    listed[parseInt(c.dataset.sp, 10)].spend = c.checked;
    render();
  });
}

// ---------- AI chat: what the app knows right now ----------

/** Everything the AI is told about: sheet data plus the app's own results, as shown on screen. */
export function aiSnapshot(demo: boolean): AiSnapshot | null {
  if (!data || !cache) return null;
  const d = data;
  const { r, fm, p, goals } = cache;
  const w = whatIf();
  const ym = (y: number, m: number) => `${y}-${String(m).padStart(2, '0')}`;
  const status = (ok: boolean, short: number) => (ok ? 'on track' : `short by ₪${Math.round(short).toLocaleString('en-US')}`);
  const owed = d.loans.reduce((a, l) => a + l.balance, 0);
  const td = today(d.holdings, p);
  const n = fm.note;
  const freeNote = n.kind === 'limited' ? `limited by ${n.goal.name} (${n.goal.year})` : n.kind === 'saveMore' ? `nothing free; saving about ₪${Math.round(n.perMonth)} more per month would fund every goal` : n.kind;
  const goalRes = goals.filter((g) => !g.retirement).map((g) => {
    const zs = r.res.filter((z) => z.g === g || z.g.series === g);
    const bad = zs.find((z) => !z.ok);
    return {
      name: g.name, due: ym(g.year, g.month || 1), amount: g.amount,
      repeats: g.everyYears ? `every ${g.everyYears} year(s)${g.untilYear ? ' until ' + g.untilYear : ''}` : undefined,
      status: zs.length ? (bad ? `${zs.filter((z) => z.ok).length} of ${zs.length} funded; short ₪${Math.round(bad.short)} in ${bad.g.year}` : 'on track') : 'outside projection',
    };
  });
  const loans = d.loans.map((l) => {
    const z = r.res.find((x) => x.g.loan === l);
    const m = loanMonths(l);
    const plan = l.kind === 'installments' ? `₪${l.monthlyPayment}/month${m != null ? ', paid off ' + ym(monthAt(start, m).year, monthAt(start, m).month0 + 1) : ', never paid off at this payment'}` : `repay ${ym(l.year, l.month)}`;
    return { name: l.name, owedToday: l.balance, plan, status: z ? status(z.ok, z.short) : '' };
  });
  const rg = goals.find((g) => g.retirement);
  const rz = rg ? r.res.find((z) => z.g === rg) : undefined;
  const S = d.settings;
  return {
    today: new Date().toISOString().slice(0, 10),
    lang: getLang(),
    example: demo,
    settings: S.raw,
    holdings: d.holdings,
    pension: d.pension,
    goals: allGoals(),
    rainyDayFund: w.reserve,
    loans: d.loans,
    deposits: d.deposits,
    grants: d.grants,
    results: {
      postTax: Math.round(td.postTax), preTax: Math.round(td.preTax), afterDebts: Math.round(td.postTax - owed), freeToday: Math.round(fm.free), freeNote,
      scenario: w.scenario, inflation: w.inflationOn ? `on (${w.inflationRatePct}%/year): amounts in today's money` : 'off: amounts in future shekels',
      goals: goalRes, loans,
      retirement: rg && S.birthYear != null ? {
        age: rg.year - S.birthYear, starts: ym(rg.year, 1), allowanceUntil: ym(rg.endYear ?? rg.year, 12), monthlyAllowance: rg.monthly ?? 0,
        totalUntilPension: rg.amount, status: rz ? status(rz.ok, rz.short) : '', setAsideToday: Math.round(fm.retirementSetAside),
        pensionCoversPct: lastCoverage != null ? Math.round(lastCoverage * 100) : '',
      } : null,
      pension: lastPension ? { totalAtPensionAge: Math.round(lastPension.total), monthlyBeforeTax: Math.round(lastPension.monthlyPreTax), monthlyAfterTax: Math.round(lastPension.monthlyAfterTax), pensionAge: S.pensionStartAge } : null,
    },
    guide: getLang() === 'he' ? guideHe : guideEn,
  };
}

// ---------- goals review (SPEC v1.27) ----------

/** The review in progress: one draft per goal, the step shown, and goals added at the end. */
let rv: { drafts: GoalDraft[]; i: number; msg: string } | null = null;

const monthOptions = (sel: number) =>
  Array.from({ length: 12 }, (_, k) => `<option value="${k + 1}"${k + 1 === sel ? ' selected' : ''}>${esc(new Date(2026, k, 1).toLocaleDateString(locale(), { month: 'long' }))}</option>`).join('');

/** Opens the review: every goal (not early retirement or the rainy day fund), one per screen. */
function goalsReview(): void {
  if (!data) return;
  const list = [...data.goals.goals.filter((g) => !g.retirement), ...pending];
  rv = { drafts: list.map(draftOf), i: 0, msg: '' };
  rvShow();
}

/** Number of goal screens (the "add a new goal" screen and the summary come after). */
const rvGoals = () => rv!.drafts.filter((d) => d.orig).length;

function rvForm(d: GoalDraft, prefix: string): string {
  const v = (x: string | number | null) => esc(x == null ? '' : String(x));
  const fld = (id: string, label: string, input: string) => `<div><label for="${prefix}${id}">${label}</label>${input}</div>`;
  return `<div class="hform">`
    + fld('n', t('name') + ' *', `<input type="text" id="${prefix}n" value="${v(d.name)}" autocomplete="off">`)
    + fld('h', t('grvHe'), `<input type="text" id="${prefix}h" dir="rtl" value="${v(d.nameHe)}" placeholder="${esc(t('grvHeP'))}" autocomplete="off">`)
    + `<div class="row">` + fld('a', t('amount') + ' *', `<input type="number" id="${prefix}a" inputmode="numeric" value="${v(d.amount || '')}">`)
    + fld('y', t('year') + ' *', `<input type="number" id="${prefix}y" inputmode="numeric" value="${v(d.year || '')}">`) + `</div>`
    + fld('m', t('month'), `<select id="${prefix}m">${monthOptions(d.month || 1)}</select>`)
    + `<div class="row">` + fld('r', t('repL'), `<input type="number" id="${prefix}r" inputmode="numeric" min="0" value="${v(d.everyYears || '')}">`)
    + fld('u', t('untilL'), `<input type="number" id="${prefix}u" inputmode="numeric" value="${v(d.untilYear)}">`) + `</div>`
    + `<label class="chk"><input type="checkbox" id="${prefix}s"${d.spend ? ' checked' : ''}><span>${t('spend')}</span></label>`
    + fld('d', t('grvDesc'), `<textarea id="${prefix}d" rows="2">${v(d.description)}</textarea>`)
    + `</div>`;
}

/** Reads the form into the draft; returns an error text if it isn't valid. */
function rvRead(d: GoalDraft, prefix: string): string | null {
  const val = (id: string) => $<HTMLInputElement>(prefix + id).value;
  d.name = val('n').trim();
  d.nameHe = val('h').trim();
  d.amount = parseFloat(val('a').replace(/,/g, '')) || 0;
  d.year = parseInt(val('y'), 10) || 0;
  d.month = parseInt(val('m'), 10) || 1;
  d.everyYears = Math.max(0, Math.round(parseFloat(val('r')) || 0));
  d.untilYear = parseInt(val('u'), 10) || null;
  d.spend = $<HTMLInputElement>(prefix + 's').checked;
  d.description = val('d').trim();
  if (d.remove) return null;
  if (!d.name || d.amount <= 0 || !(d.year >= start.year && d.year <= start.year + 60)) return t('need', { y: start.year });
  if (d.everyYears > 0 && d.untilYear && d.untilYear < d.year) return t('needRep');
  return null;
}

function rvShow(): void {
  if (!rv || !data) return;
  const n = rvGoals();
  const i = rv.i;
  const msg = rv.msg ? `<div class="dnote ok">${esc(rv.msg)}</div>` : '';
  rv.msg = '';
  const bar = (k: number) => `<div class="rvbar" aria-hidden="true"><i style="width:${((k / (n + 1)) * 100).toFixed(1)}%"></i></div>`;
  if (i < n) {
    const d = rv.drafts.filter((x) => x.orig)[i];
    openDialog(t('grvT'), t('grvOf', { i: i + 1, n }),
      bar(i) + msg + (i === 0 ? `<div class="dnote">${t('grvNote')}</div>` : '')
      + (d.orig?.pending ? `<div class="dnote">${t('ns')}</div>` : '')
      + (d.remove ? `<div class="dnote bad">${t('grvRemoved')}</div>` : '')
      + `<fieldset class="rvf"${d.remove ? ' disabled' : ''}>${rvForm(d, 'rv_')}</fieldset>`
      + `<div class="dnote bad" id="rvErr" aria-live="polite"></div>`
      + `<div class="dlg-btns"><button type="button" class="s" id="rvBack"${i === 0 ? ' disabled' : ''}>${t('grvBack')}</button><button type="button" id="rvNext">${t('grvNext')}</button></div>`
      + `<div class="dlg-btns"><button type="button" class="s${d.remove ? '' : ' bad'}" id="rvRm">${t(d.remove ? 'grvKeep' : 'grvRemove')}</button><button type="button" class="s" id="rvSkip">${t('grvSkip')}</button></div>`);
    const go = (to: number) => {
      const err = rvRead(d, 'rv_');
      if (err && to > i) return void ($('rvErr').textContent = err);
      rv!.i = to;
      rvShow();
    };
    $('rvBack').addEventListener('click', () => go(i - 1));
    $('rvNext').addEventListener('click', () => go(i + 1));
    // Straight to "add a new goal"; what was typed on this goal is kept (and checked).
    $('rvSkip').addEventListener('click', () => go(n));
    $('rvRm').addEventListener('click', () => {
      rvRead(d, 'rv_');
      d.remove = !d.remove;
      rvShow();
    });
    return;
  }
  if (i === n) {
    const added = rv.drafts.filter((x) => !x.orig);
    const blank: GoalDraft = { name: '', nameHe: '', amount: 0, year: 0, month: 1, spend: true, everyYears: 0, untilYear: null, description: '', remove: false };
    openDialog(t('grvT'), t('grvNewT'),
      bar(n) + msg + `<div class="dnote">${t('grvNewN')}</div>`
      + (added.length ? `<div class="rvadded">${added.map((x, k) => `<div class="bk"><span>➕ ${esc(x.name)}</span><span>${f(x.amount)} · ${x.year} <button type="button" class="s" data-rvdel="${k}">${t('rm')}</button></span></div>`).join('')}</div>` : '')
      + rvForm(blank, 'rvn_')
      + `<div class="dnote bad" id="rvErr" aria-live="polite"></div>`
      + `<div class="dlg-btns"><button type="button" class="s" id="rvAdd">${t('grvAdd')}</button></div>`
      + `<div class="dlg-btns"><button type="button" class="s" id="rvBack"${n === 0 ? ' disabled' : ''}>${t('grvBack')}</button><button type="button" id="rvNext">${t('grvFinish')}</button></div>`);
    $('rvAdd').addEventListener('click', () => {
      const d = { ...blank };
      const err = rvRead(d, 'rvn_');
      if (err) return void ($('rvErr').textContent = err);
      rv!.drafts.push(d);
      rv!.msg = t('grvAdded', { n: d.name });
      rvShow();
    });
    $('dlgB').querySelectorAll<HTMLButtonElement>('[data-rvdel]').forEach((b) =>
      b.addEventListener('click', () => {
        const x = added[Number(b.dataset.rvdel)];
        rv!.drafts.splice(rv!.drafts.indexOf(x), 1);
        rvShow();
      }),
    );
    $('rvBack').addEventListener('click', () => ((rv!.i = n - 1), rvShow()));
    // Something typed but not added yet is added on Finish, so it isn't lost.
    $('rvNext').addEventListener('click', () => {
      if (inp('rvn_n').value.trim() || inp('rvn_a').value.trim()) {
        const d = { ...blank };
        const err = rvRead(d, 'rvn_');
        if (err) return void ($('rvErr').textContent = err);
        rv!.drafts.push(d);
      }
      rv!.i = n + 1;
      rvShow();
    });
    return;
  }
  // Summary: what will change, then ask before writing.
  const p = planGoals(data.goals, rv.drafts);
  const label = (k: keyof GoalDraft) => t(('grvF_' + k) as 'grvF_name');
  const changed = rv.drafts.filter((d) => d.orig?.row && !d.remove && changedFields(d).length);
  const removed = rv.drafts.filter((d) => d.orig?.row && d.remove);
  const fresh = rv.drafts.filter((d) => !d.remove && !d.orig?.row);
  const list = (title: string, ds: GoalDraft[], line: (d: GoalDraft) => string) =>
    ds.length ? sec(`${title} (${ds.length})`) + ds.map((d) => `<div class="bk"><span>${esc(goalName(d.name, d.nameHe))}</span><span class="lbl">${line(d)}</span></div>`).join('') : '';
  const any = changed.length + removed.length + fresh.length > 0;
  openDialog(t('grvT'), t('grvSumT'),
    bar(n + 1)
    + (any
      ? list(t('grvChg'), changed, (d) => changedFields(d).map(label).join(', '))
        + list(t('grvRm'), removed, () => '')
        + list(t('grvNew'), fresh, (d) => `${f(d.amount)} · ${d.year}`)
        + (p.header.length ? `<div class="dnote">${t('grvCols', { c: p.header.map((h) => h.values[0][0]).join(', ') })}</div>` : '')
        + `<p class="rvask">${t('grvAsk')}</p>`
        + `<div class="dlg-btns"><button type="button" id="rvWrite">${t('grvWrite')}</button><button type="button" class="s" id="rvBack">${t('grvBack')}</button></div>`
        + `<div class="dlg-btns"><button type="button" class="s bad" id="rvDiscard">${t('grvDiscard')}</button></div>`
      : `<div class="dnote">${t('grvNone')}</div><div class="dlg-btns"><button type="button" class="s" id="rvBack">${t('grvBack')}</button><button type="button" id="rvDiscard">${t('close')}</button></div>`)
    + `<div class="dnote" id="rvMsg" aria-live="polite"></div>`);
  $('rvBack').addEventListener('click', () => ((rv!.i = n), rvShow()));
  $('rvDiscard').addEventListener('click', () => {
    rv = null;
    $<HTMLDialogElement>('dlg').close();
  });
  if (any) $('rvWrite').addEventListener('click', () => void rvWrite());
}

async function rvWrite(): Promise<void> {
  if (!rv || !data) return;
  if (deps.demo()) return void ($('rvMsg').textContent = t('demoNoSave'));
  const c = deps.client();
  if (!c) return;
  inp('rvWrite').disabled = true;
  $('rvMsg').textContent = t('wr');
  try {
    await saveGoalsReview(c, data.goals, rv.drafts);
    rv = null;
    pending = [];
    await load();
    $<HTMLDialogElement>('dlg').close();
    $('gm').textContent = t('grvSaved');
  } catch (e) {
    if (e instanceof SheetsError && e.code === 'auth') deps.onAuthError();
    $('rvMsg').textContent = errorText(e);
    inp('rvWrite').disabled = false;
  }
}

// ---------- Delta report import (SPEC v1.28) ----------

/**
 * Reads one or more Delta report PDFs on the phone (e.g. one per family member), then shows
 * what they would change, together, for the user to pick.
 */
async function deltaImport(files: File[]): Promise<void> {
  if (!data) return;
  openDialog(t('dlT'), '', `<div class="dnote">${t('dlReading')}</div>`);
  const pages = [];
  try {
    // pdf.js is only loaded when a report is imported.
    const { pdfItems, PdfPasswordError } = await import('../import/pdf');
    for (const file of files) {
      const buf = await file.arrayBuffer();
      let password: string | undefined;
      for (;;) {
        try {
          pages.push(...(await pdfItems(buf, password)));
          break;
        } catch (e) {
          if (!(e instanceof PdfPasswordError)) throw e;
          const pw = prompt(`${file.name}\n${t(e.retry ? 'dlPassBad' : 'dlPass')}`);
          if (pw == null) return void ($('dlgB').innerHTML = `<div class="dnote">${esc(file.name)}: ${t('dlPassNo')}</div>`);
          password = pw;
        }
      }
    }
  } catch (e) {
    return void ($('dlgB').innerHTML = `<div class="dnote bad">${esc(String((e as Error)?.message ?? e))}</div>`);
  }
  dlFiles = files.length;
  const report = parseDelta(pages);
  if (!report.products.length) return void ($('dlgB').innerHTML = `<div class="dnote bad">${t('dlNone')}</div>`);
  const plan = planImport(report, { header: data.headers.holdings, rows: data.holdingsRows }, { header: data.headers.pension, rows: data.pensionRows });
  dlShow(report.produced, plan);
}

/** The report's status words, in English when the app is. */
const DL_STATUS: Record<string, 'dlS_on' | 'dlS_off' | 'dlS_end' | 'dlS_unk'> = { 'פעיל': 'dlS_on', 'לא פעיל': 'dlS_off', 'תום תקופה': 'dlS_end', 'לא ידוע': 'dlS_unk' };
const dlStatus = (s: string) => (DL_STATUS[s] ? t(DL_STATUS[s]) : s);
const dlLabel = (field: string) => t(('dlF_' + field) as 'dlF_fund_number');

/** How many PDFs the import read (shown in the summary). */
let dlFiles = 1;

/** The report's product types, as the app's holding types (in the app's language). */
const DL_TYPE: Record<string, string> = { 'קרן פנסיה': 'Pension', 'קופת גמל להשקעה': 'Investment fund', 'קרן השתלמות': 'Study fund', 'קופת גמל': 'Investment fund', 'ביטוח חיים וחסכון': 'Savings plan', 'חיים משולב חסכון': 'Savings plan', 'ביטוח מנהלים': 'Pension', 'פוליסת חיסכון': 'Savings plan' };
const dlType = (s: string) => (DL_TYPE[s] ? ty(DL_TYPE[s]) : s);

/** "10/2026" → "Oct 2026" in the app's language. */
function dlMonth(mm: string | null | undefined): string {
  const m = /^(\d{2})\/(\d{4})$/.exec(mm ?? '');
  return m ? new Date(+m[2], +m[1] - 1, 1).toLocaleDateString(locale(), { month: 'short', year: 'numeric' }) : '–';
}

/** A value as shown in the review: money, percent, a date in words, or tracks one per line. */
function dlShowValue(field: string, v: unknown): string {
  if (v === '' || v == null) return `<span class="lbl">${t('dlEmptyV')}</span>`;
  if (/amount/.test(field)) return f(Number(v));
  if (/_pct$/.test(field)) return `${Number(v)}%`;
  if (field === 'last_updated' && /^\d{4}-\d{2}-\d{2}$/.test(String(v))) return esc(dayText(String(v)));
  if (field === 'fund_number') return String(v).split(/\),\s*\(/).map((x) => esc(x.replace(/^\(|\)$/g, '').replace(',', ' · '))).join('<br>');
  return esc(String(v));
}

/** How much a value moves: "+₪37,565 (+1.9%)" for money, "−0.15 pts" for a percentage. */
function dlDelta(field: string, old: unknown, v: unknown): string {
  const o = typeof old === 'number' ? old : parseFloat(String(old ?? '').replace(/,/g, ''));
  const n = Number(v);
  if (!Number.isFinite(o) || !Number.isFinite(n) || typeof v !== 'number') return '';
  const d = n - o;
  if (!d) return '';
  const sign = d > 0 ? '+' : '−';
  const cls = d > 0 ? 'up' : 'down';
  if (/amount/.test(field)) return `<span class="dld ${cls}">${sign}${f(Math.abs(d))}${o ? ` (${sign}${Math.abs((d / o) * 100).toFixed(1)}%)` : ''}</span>`;
  if (/_pct$/.test(field)) return `<span class="dld ${cls}">${sign}${Math.abs(d).toFixed(2).replace(/\.?0+$/, '')} ${t('dlPts')}</span>`;
  return '';
}

/** One line of what the report says about a fund beyond the cells it changes. */
function dlFacts(p: DeltaProduct): string {
  const tr = p.tracks;
  const tot = tr.reduce((a, x) => a + (x.amount ?? 0), 0);
  const avg = (k: 'ytd' | 'stocksPct') => {
    if (!tr.length || tr.some((x) => x[k] == null)) return null;
    if (tr.length === 1) return tr[0][k]!;
    return tot ? tr.reduce((a, x) => a + (x.amount ?? 0) * x[k]!, 0) / tot : null;
  };
  const ytd = avg('ytd');
  const st = avg('stocksPct');
  const parts = [
    p.balance != null ? t('dlFBal', { v: f(p.balance) }) : '',
    ytd != null ? t('dlFYtd', { v: `${ytd > 0 ? '+' : ''}${ytd.toFixed(1)}%` }) : '',
    p.depositsThisYear ? t('dlFDep', { v: f(p.depositsThisYear) }) : '',
    st != null ? t('dlFStocks', { v: `${Math.round(Math.min(100, st))}%` }) : '',
  ].filter(Boolean);
  return parts.length ? `<div class="dlfacts"><span class="lbl">${t('dlFacts', { d: dlMonth(p.asOf) })}</span> ${parts.join(' · ')}</div>` : '';
}

interface DlCard {
  tab: 'Holdings' | 'Pension';
  row: number;
  name: string;
  sub: string;
  balance: number | null;
  /** Why there's no data (no-data cards only). */
  why?: string;
  match?: ImportPlan['matched'][number];
}

/** Every holding and pension fund of the sheet, with what the report says about it. */
function dlCards(plan: ImportPlan): DlCard[] {
  if (!data) return [];
  const out: DlCard[] = [];
  const NOT_COVERED = new Set(['Brokerage', 'Cash', 'Stocks', 'Stocks (unvested)']);
  const add = (tab: DlCard['tab'], header: string[], rows: Rows, amountCol: string) => {
    const c = (k: string) => header.indexOf(k);
    rows.forEach((r, i) => {
      if (i === 0) return;
      const name = String(r[c('name')] ?? '').trim();
      if (!name) return;
      const type = tab === 'Pension' ? ty('Pension') : String(r[c('type')] ?? '');
      const vendor = String(r[c('vendor')] ?? r[c('owner')] ?? '').trim();
      const acc = String(r[c('account_number')] ?? '').replace(/\D/g, '');
      const ccy = String(r[c('currency')] ?? 'ILS').trim().toUpperCase() || 'ILS';
      const amt = parseFloat(String(r[c(amountCol)] ?? '').replace(/,/g, ''));
      const match = plan.matched.find((m) => m.tab === tab && m.row === i + 1);
      const why = match ? undefined : !acc ? t('dlWhyNoAcc') : tab === 'Holdings' && NOT_COVERED.has(String(r[c('type')] ?? '')) ? t('dlWhyKind') : t('dlWhyNotIn');
      out.push({
        tab, row: i + 1, name, match, why,
        sub: [tab === 'Holdings' ? ty(type) : t('dlTabP'), vendor, acc ? '…' + acc.slice(-4) : ''].filter(Boolean).map(esc).join(' · '),
        balance: Number.isFinite(amt) && ccy === 'ILS' ? amt : null,
      });
    });
  };
  add('Holdings', data.headers.holdings, data.holdingsRows, 'current_amount');
  add('Pension', data.headers.pension, data.pensionRows, 'current_amount_ILS');
  return out;
}

function dlShow(produced: string | null, plan: ImportPlan): void {
  const ps = plan.proposals;
  const cards = dlCards(plan);
  const changes = (c: DlCard) => ps.map((p, i) => ({ p, i })).filter(({ p }) => p.tab === c.tab && p.row === c.row);
  const upd = cards.filter((c) => c.match && changes(c).length);
  const same = cards.filter((c) => c.match && !changes(c).length);
  const none = cards.filter((c) => !c.match);
  const asOf = [...new Set(plan.matched.map((m) => dlMonth(m.product.asOf)))].join(', ') || '–';

  const tile = (cls: string, n: number, label: string, target: string) =>
    `<button type="button" class="dltile ${cls}" data-dlgo="${target}"${n ? '' : ' disabled'}><b>${n}</b><span>${label}</span></button>`;
  let body = `<div class="dlsum">`
    + `<div class="dlsumh">📄 ${t(dlFiles === 1 ? 'dlHead1' : 'dlHead', { n: dlFiles, d: asOf })}${produced ? ` <span class="lbl">· ${t('dlMade', { d: produced })}</span>` : ''}</div>`
    + `<div class="dltiles">${tile('t-upd', upd.length, t('dlSumUpd'), 'dlSecUpd')}${tile('t-same', same.length, t('dlSumSame'), 'dlSecSame')}${tile('t-none', none.length, t('dlSumNo'), 'dlSecNo')}${tile('t-new', plan.unmatched.length, t('dlSumNew'), 'dlSecNew')}</div>`
    + `<div class="dnote">🔒 ${t('dlPrivacy')}</div></div>`;

  const head = (c: DlCard, pill: string) =>
    `<div class="dlch"><div class="dlcn"><b>${esc(c.name)}</b><div class="lbl">${c.sub}</div></div><span class="dlpill ${pill}">${pillText(c)}</span></div>`;
  const pillText = (c: DlCard) => {
    if (!c.match) return t('dlPillNo');
    const n = changes(c).length;
    return n ? (n === 1 ? t('dlPillChg1') : t('dlPillChg', { n })) : t('dlPillSame');
  };

  if (upd.length) {
    body += `<h3 class="dlsec" id="dlSecUpd">${t('dlSecUpd', { n: upd.length })}</h3>`;
    for (const c of upd) {
      const pr = c.match!.product;
      body += `<div class="dlcard c-upd">${head(c, 'p-upd')}`;
      if (pr.status === 'תום תקופה') body += `<div class="dlwarn">⚠️ ${esc(t('dlEnd', { s: dlStatus(pr.status) }))}</div>`;
      for (const { p, i } of changes(c)) {
        body += `<label class="dlrow${p.doubt ? ' doubt' : ''}"><input type="checkbox" data-dl="${i}"${p.doubt ? '' : ' checked'}>`
          + `<span class="dlbody"><span class="dlf">${dlLabel(p.field)}</span>`
          + `<span class="dlv"><span class="old">${dlShowValue(p.field, p.old)}</span><span class="arr" aria-hidden="true">→</span><b>${dlShowValue(p.field, p.value)}</b>${dlDelta(p.field, p.old, p.value)}</span>`
          + (p.doubt ? `<span class="dlwarn">⚠️ ${t(p.doubt === 'zeroFee' ? 'dlZero' : 'dlIns')}</span>` : '')
          + `</span></label>`;
      }
      body += dlFacts(pr) + `</div>`;
    }
  }
  if (same.length) {
    body += `<h3 class="dlsec" id="dlSecSame">${t('dlSecSame', { n: same.length })}</h3>`;
    for (const c of same) body += `<div class="dlcard c-same">${head(c, 'p-same')}${dlFacts(c.match!.product)}</div>`;
  }
  if (none.length) {
    body += `<h3 class="dlsec" id="dlSecNo">${t('dlSecNo', { n: none.length })}</h3><div class="dnote">${t('dlNoN')}</div>`;
    for (const c of none) body += `<div class="dlcard c-none">${head(c, 'p-none')}<div class="dlwhy">${esc(c.why ?? '')}</div></div>`;
  }
  if (plan.unmatched.length) {
    body += `<h3 class="dlsec" id="dlSecNew">${t('dlSecNew', { n: plan.unmatched.length })}</h3><div class="dnote">${t('dlNotInN')}</div>`;
    for (const p of plan.unmatched)
      body += `<div class="dlcard c-new"><div class="dlch"><div class="dlcn"><b>${esc(dlType(p.type))}</b><div class="lbl">${[p.company, p.account].filter(Boolean).map(esc).join(' · ')}</div></div><span class="dlpill p-new">${t('dlPillNew')}</span></div>${dlFacts(p)}</div>`;
  }
  if (plan.empty.length) body += `<div class="dnote">${t('dlEmpty', { n: plan.empty.length })}</div>`;

  body += `<div class="dlfoot">`
    + (ps.length
      ? `<div class="dlbar"><span class="dlsel"><button type="button" class="lnk" id="dlAll">${t('dlAll')}</button><span aria-hidden="true">·</span><button type="button" class="lnk" id="dlNo">${t('dlNoneSel')}</button></span><button type="button" id="dlWrite"></button></div>`
      : `<div class="dlbar"><span class="dnote ok">${t('dlNoChg')}</span><button type="button" class="s" id="dlClose">${t('close')}</button></div>`)
    + `<div class="dnote" id="dlMsg" aria-live="polite"></div></div>`;
  openDialog(t('dlT'), '', body);
  $('dlg').classList.add('tall');

  $('dlgB').querySelectorAll<HTMLButtonElement>('[data-dlgo]').forEach((b) =>
    b.addEventListener('click', () => document.getElementById(b.dataset.dlgo!)?.scrollIntoView({ behavior: 'smooth', block: 'start' })),
  );
  const boxes = () => [...$('dlgB').querySelectorAll<HTMLInputElement>('[data-dl]')];
  const count = () => {
    if (!ps.length) return;
    const k = boxes().filter((b) => b.checked).length;
    const w = inp('dlWrite');
    w.textContent = k === 0 ? t('dlWrite0') : k === 1 ? t('dlWrite1') : t('dlWrite', { n: k });
    w.disabled = k === 0;
  };
  boxes().forEach((b) => b.addEventListener('change', count));
  count();
  if (!ps.length) return void $('dlClose').addEventListener('click', () => $<HTMLDialogElement>('dlg').close());
  $('dlAll').addEventListener('click', () => (boxes().forEach((b) => (b.checked = true)), count()));
  $('dlNo').addEventListener('click', () => (boxes().forEach((b) => (b.checked = false)), count()));
  $('dlWrite').addEventListener('click', () => void dlWrite(boxes().filter((b) => b.checked).map((b) => ps[Number(b.dataset.dl)])));
}

async function dlWrite(chosen: Proposal[]): Promise<void> {
  if (!data || !chosen.length) return;
  if (deps.demo()) return void ($('dlMsg').textContent = t('demoNoSave'));
  const c = deps.client();
  if (!c) return;
  inp('dlWrite').disabled = true;
  $('dlMsg').textContent = t('wr');
  try {
    const skipped = await applyProposals(c, chosen, { Holdings: data.headers.holdings, Pension: data.headers.pension });
    await load();
    backupAfterImport(__APP_VERSION__);
    const done = chosen.length - skipped.length;
    openDialog(t('dlT'), '', `<div class="dnote ok">${t('dlDone', { n: done })}</div>`
      + (skipped.length ? `<div class="dnote bad">${esc(t('dlSkip', { f: skipped.map((p) => `${p.name}: ${dlLabel(p.field)}`).join(', ') }))}</div>` : '')
      + `<div class="dlg-btns"><button type="button" class="s" id="dlClose">${t('close')}</button></div>`);
    $('dlClose').addEventListener('click', () => $<HTMLDialogElement>('dlg').close());
  } catch (e) {
    if (e instanceof SheetsError && e.code === 'auth') deps.onAuthError();
    $('dlMsg').textContent = errorText(e);
    inp('dlWrite').disabled = false;
  }
}

