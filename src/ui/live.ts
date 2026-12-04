// Live quote pills at the top of the main screen (SPEC v1.46): USD → ILS and your stock, re-read from the
// sheet every 10 seconds while the app is open and on screen. A value that changed flashes.

import type { SheetsClient } from '../sheets/api';
import { readQuotes, type Quote } from '../sheets/live';
import { t } from './i18n';

const EVERY_MS = 10_000;
const SYM: Record<string, string> = { ILS: '₪', USD: '$', EUR: '€' };

let timer: ReturnType<typeof setInterval> | null = null;
let client: () => SheetsClient | null = () => null;
let last = new Map<string, number>();
let busy = false;

function fmt(q: Quote): string {
  const d = q.label === 'USD/ILS' ? 4 : 2;
  return '⁦' + (SYM[q.currency] ?? '') + q.value.toFixed(d) + '⁩';
}

/** Draws the pills; a value different from the last one shown flashes up or down. */
export function showQuotes(qs: Quote[], when: Date | null, example = false): void {
  const el = document.getElementById('live');
  if (!el) return;
  el.hidden = !qs.length;
  el.innerHTML = qs.map((q) => {
    const prev = last.get(q.label);
    const moved = prev != null && Math.abs(prev - q.value) > 1e-9 ? (q.value > prev ? ' up' : ' down') : '';
    const ch = q.changePct == null ? '' : `<span class="lvch ${q.changePct > 0 ? 'pos' : q.changePct < 0 ? 'neg' : ''}">${q.changePct > 0 ? '▲' : q.changePct < 0 ? '▼' : '•'} ⁦${Math.abs(q.changePct).toFixed(2)}%⁩</span>`;
    return `<span class="lv${moved}" title="${q.label}">${example ? '' : '<i class="lvdot" aria-hidden="true"></i>'}<span class="lvl">${q.label === 'USD/ILS' ? 'USD' : q.label}</span><b class="lvv">${fmt(q)}</b>${ch}</span>`;
  }).join('')
    + `<span class="lvt" id="liveT">${example ? t('lvExample') : when ? t('lvAt', { t: when.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) }) : ''}</span>`;
  el.title = example ? t('lvExample') : when ? t('lvAt', { t: when.toLocaleTimeString('en-GB') }) : '';
  last = new Map(qs.map((q) => [q.label, q.value]));
}

async function tick(): Promise<void> {
  const c = client();
  if (!c || busy || document.hidden || document.getElementById('app')?.hidden) return;
  busy = true;
  try {
    showQuotes(await readQuotes(c), new Date());
  } catch {
    /* Offline or a hiccup: keep the last values; the next tick tries again. */
  } finally {
    busy = false;
  }
}

/** Starts the 10-second refresh (once); a return to the app refreshes at once. */
export function startQuotes(getClient: () => SheetsClient | null): void {
  client = getClient;
  if (timer) return;
  timer = setInterval(() => void tick(), EVERY_MS);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) void tick();
  });
}

export function stopQuotes(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
