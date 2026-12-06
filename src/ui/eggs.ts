// Little surprises. Switched on by the sheet (Settings `eggs` = 1); each phone then picks its own from the 🥚
// button at the bottom. Defaults depend on the phone (money rain on Android). Choices stay on the phone.

import { get, KEYS, set } from '../storage';
import { t } from './i18n';

type EggId = 'money' | 'confetti' | 'piggy' | 'unicorn';
interface Egg { id: EggId; icon: string }
const EGGS: Egg[] = [
  { id: 'money', icon: '💸' },
  { id: 'confetti', icon: '🎉' },
  { id: 'piggy', icon: '🐷' },
  { id: 'unicorn', icon: '🦄' },
];

export const isAndroid = () => /Android/i.test(navigator.userAgent) || (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform === 'Android';
const calm = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

/** Only what this phone's user ticked or unticked themselves. */
function saved(): Record<string, boolean> {
  try {
    return JSON.parse(get(KEYS.eggs) || '{}') as Record<string, boolean>;
  } catch {
    return {};
  }
}
/** This phone's choices; anything never changed by hand follows the phone's default (money rain on Android). */
function chosen(): Record<string, boolean> {
  const defaults: Record<EggId, boolean> = { money: isAndroid(), confetti: false, piggy: false, unicorn: false };
  return { ...defaults, ...saved() };
}
const on = (id: EggId) => !!chosen()[id];

/** The sheet's switch: Settings `eggs` is 1 (or "on", "yes", "true"). */
export function eggsAllowed(settingsRows: unknown[][]): boolean {
  const r = settingsRows.find((x) => String(x?.[0] ?? '').trim() === 'eggs');
  return /^(1|on|yes|true)$/i.test(String(r?.[1] ?? '').trim());
}

// ---------- the eggs ----------

/** Falling emojis over the whole screen for a few seconds (taps go through). */
function rain(chars: string[], count: number, ms = 4200): void {
  if (calm()) return;
  const box = document.createElement('div');
  box.className = 'egg-rain';
  box.setAttribute('aria-hidden', 'true');
  for (let i = 0; i < count; i++) {
    const s = document.createElement('span');
    s.textContent = chars[i % chars.length];
    s.style.left = Math.random() * 100 + '%';
    s.style.fontSize = 18 + Math.random() * 18 + 'px';
    s.style.animationDuration = 2.2 + Math.random() * 1.8 + 's';
    s.style.animationDelay = Math.random() * 1.4 + 's';
    s.style.setProperty('--spin', (Math.random() * 360 - 180).toFixed(0) + 'deg');
    box.appendChild(s);
  }
  document.body.appendChild(box);
  setTimeout(() => box.remove(), ms + 1500);
}

const MONEY = ['💵', '💰', '💸', '🤑', '$', '💲', '🎿', '⛷️'];
const moneyRain = () => rain(MONEY, 46);

/**
 * Money rain that keeps falling while it is switched on: a few notes a second, each removed when it lands.
 * Nothing is added while the app is in the background.
 */
let rainBox: HTMLDivElement | null = null;
let rainTimer: ReturnType<typeof setInterval> | null = null;
function startMoneyRain(): void {
  // A deliberate choice, so it runs even with "reduce motion" on (many Android phones switch animations off).
  if (rainTimer) return;
  rainBox = document.createElement('div');
  rainBox.className = 'egg-rain keep';
  rainBox.setAttribute('aria-hidden', 'true');
  document.body.appendChild(rainBox);
  const drop = () => {
    if (document.hidden || !rainBox) return;
    const s = document.createElement('span');
    s.textContent = MONEY[Math.floor(Math.random() * MONEY.length)];
    s.style.left = Math.random() * 100 + '%';
    s.style.fontSize = 18 + Math.random() * 18 + 'px';
    s.style.animationDuration = 3 + Math.random() * 2.5 + 's';
    s.style.setProperty('--spin', (Math.random() * 360 - 180).toFixed(0) + 'deg');
    s.addEventListener('animationend', () => s.remove());
    rainBox.appendChild(s);
  };
  for (let i = 0; i < 6; i++) setTimeout(drop, i * 120);
  rainTimer = setInterval(drop, 280);
}
function stopMoneyRain(): void {
  if (rainTimer) clearInterval(rainTimer);
  rainTimer = null;
  rainBox?.remove();
  rainBox = null;
}
const confetti = () => rain(['🎉', '🎊', '✨', '🥳', '⭐'], 40);

function piggy(): void {
  if (calm()) return;
  const p = document.createElement('div');
  p.className = 'egg-piggy';
  p.setAttribute('aria-hidden', 'true');
  p.textContent = '🐷';
  document.body.appendChild(p);
  setTimeout(() => p.remove(), 6500);
}

function unicorn(onOff: boolean): void {
  document.documentElement.classList.toggle('egg-unicorn', onOff);
}

/** Once per load of the main screen: the eggs this phone has on. `allGoalsOk`: every goal is on track. */
export function runEggs(allowed: boolean, allGoalsOk: boolean): void {
  const b = document.getElementById('eggBtn');
  if (b) b.hidden = !allowed;
  unicorn(allowed && on('unicorn'));
  if (allowed && on('money')) startMoneyRain();
  else stopMoneyRain();
  if (!allowed) return;
  if (on('confetti') && allGoalsOk) setTimeout(confetti, on('money') ? 2500 : 0);
  if (on('piggy')) setTimeout(piggy, 1200);
}

// ---------- the 🥚 picker ----------

export function showEggs(openDialog: (title: string, sub: string, body: string) => void): void {
  const c = chosen();
  openDialog('🥚 ' + t('egT'), '', `<p class="dsub">${t('egN')}</p>`
    + EGGS.map((e) => `<label class="egg-row"><input type="checkbox" data-egg="${e.id}"${c[e.id] ? ' checked' : ''}><span class="egg-ic">${e.icon}</span><span><b>${t(('eg_' + e.id) as 'eg_money')}</b><span class="lbl">${t(('egd_' + e.id) as 'egd_money')}</span></span><button type="button" class="s" data-try="${e.id}">${t('egTry')}</button></label>`).join(''));
  const body = document.getElementById('dlgB')!;
  body.querySelectorAll<HTMLInputElement>('input[data-egg]').forEach((x) =>
    x.addEventListener('change', () => {
      // Save just this egg, so the others keep following the phone's default.
      const mine = saved();
      mine[x.dataset.egg!] = x.checked;
      set(KEYS.eggs, JSON.stringify(mine));
      if (x.dataset.egg === 'unicorn') unicorn(x.checked);
      if (x.dataset.egg === 'money') {
        if (x.checked) startMoneyRain();
        else stopMoneyRain();
      }
    }),
  );
  body.querySelectorAll<HTMLButtonElement>('button[data-try]').forEach((b) =>
    b.addEventListener('click', (ev) => {
      ev.preventDefault();
      const id = b.dataset.try as EggId;
      if (id === 'money') moneyRain();
      else if (id === 'confetti') confetti();
      else if (id === 'piggy') piggy();
      else unicorn(!document.documentElement.classList.contains('egg-unicorn'));
    }),
  );
}
