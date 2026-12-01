// 🛟 Backups window (SPEC v1.43), from the button at the bottom of the main screen: Drive backups on/off,
// back up now, the list of backups, and restoring one into a new sheet or over this one. Also works without
// Drive: save a backup file to the phone, and restore from one.

import { getToken, hasDrive, driveWanted } from '../sheets/auth';
import { SheetsClient } from '../sheets/api';
import { DriveClient, type DriveFile } from '../sheets/drive';
import { backupName, backupToDrive, listAllBackups, listBackups, makeBackup, monthlyDue, parseBackup, readForBackup, restoreOver, restoreToNew, type Backup, type BackupKind } from '../sheets/backup';
import { t } from './i18n';
import { get, KEYS, set } from '../storage';

export interface BackupDeps {
  client: () => SheetsClient | null;
  demo: () => boolean;
  openDialog: (title: string, sub: string, body: string) => void;
  /** Sign in again asking for Drive too (popup: resolves when done; redirect: leaves the page). */
  connectDrive: () => Promise<void>;
  /** Save a new sheet to the phone's list and open it. */
  openSheet: (id: string, nick: string) => void;
  /** Reload this sheet after a restore over it. */
  reload: () => Promise<void>;
}

let deps: BackupDeps;
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const esc = (s: string) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const drive = () => new DriveClient(() => getToken()?.accessToken ?? null);
const when = (iso: string) => new Date(iso).toLocaleString(document.documentElement.lang === 'he' ? 'he-IL' : 'en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const KIND: Record<BackupKind, string> = { monthly: 'bkMonthly', import: 'bkImport', manual: 'bkManual', 'pre-restore': 'bkPre' };
const kindText = (k: string | undefined) => t((KIND[(k ?? 'manual') as BackupKind] ?? 'bkManual') as 'bkMonthly');
const kb = (n: string | number | undefined) => (n == null ? '' : Math.max(1, Math.round(+n / 1024)) + ' KB');

/** The line under the Backups button: "Last backup …", "No backups yet", or "Drive backups are off". */
function lastMap(): Record<string, string> {
  try {
    return JSON.parse(get(KEYS.bkLast) || '{}') as Record<string, string>;
  } catch {
    return {};
  }
}
function rememberLast(sheet: string, iso: string | null): void {
  const m = lastMap();
  if (iso) m[sheet] = iso;
  else delete m[sheet];
  set(KEYS.bkLast, JSON.stringify(m));
  showLastLine();
}
export function showLastLine(): void {
  const el = document.getElementById('bkLast2');
  const c = deps?.client();
  if (!el || !c) return;
  const iso = lastMap()[c.id];
  el.textContent = !driveWanted() ? t('bkLineOff') : iso ? t('bkLine', { d: when(iso) }) : t('bkLineNone');
}

/** Sheets this session already checked for a monthly backup. */
const checked = new Set<string>();

/**
 * After a load: the first load of a calendar month makes the monthly backup. Quiet: does nothing without Drive,
 * in example mode, or if anything fails (the next load tries again).
 */
export function autoBackup(version: string): void {
  const c = deps?.client();
  if (!c || deps.demo() || !driveWanted() || !hasDrive() || checked.has(c.id)) return;
  checked.add(c.id);
  listBackups(drive(), c.id)
    .then((files) => {
      rememberLast(c.id, files[0]?.createdTime ?? null);
      return monthlyDue(files, new Date()) ? backupToDrive(c, drive(), 'monthly', version).then((f) => rememberLast(c.id, f.createdTime)) : null;
    })
    .catch(() => checked.delete(c.id));
}

/** After a Delta import was written: a backup of the new state (quiet). */
export function backupAfterImport(version: string): void {
  const c = deps?.client();
  if (!c || deps.demo() || !hasDrive()) return;
  backupToDrive(c, drive(), 'import', version).then((f) => rememberLast(c.id, f.createdTime)).catch(() => {
    /* not critical */
  });
}

let version = '';
let files: DriveFile[] = [];
/** A backup picked from a file on the phone. */
let fromFile: Backup | null = null;

/** Opens the window: status, actions, and the list of backups. */
export async function showBackups(): Promise<void> {
  fromFile = null;
  const body = () => {
    if (deps.demo()) return `<p class="dnote">${esc(t('bkDemo'))}</p>`;
    const on = driveWanted() && hasDrive();
    return `<p class="dsub">${esc(t('bkWhat'))}</p>`
      + `<div class="dsec">☁️ ${esc(t('bkDriveT'))}</div>`
      + (on
        ? `<div class="bkst ok">✅ ${esc(t('bkOn'))}<span id="bkLast"></span></div><div class="dlg-btns"><button type="button" id="bkNow">💾 ${esc(t('bkNow'))}</button></div>`
        : `<div class="bkst">⚪ ${esc(t('bkOff'))}</div><p class="dnote">${esc(t('bkPerm'))}</p><div class="dlg-btns"><button type="button" id="bkOnB">☁️ ${esc(t('bkTurnOn'))}</button></div>`)
      + `<div id="bkMsg" class="dnote" aria-live="polite"></div>`
      + `<div class="dsec">🛟 ${esc(t('bkRestT'))}</div>`
      + (on ? `<div id="bkList"><p class="dnote">⏳ ${esc(t('bkLoading'))}</p></div>` : '')
      + `<div class="dlg-btns"><button type="button" class="s" id="bkFileB">📂 ${esc(t('bkFromFile'))}</button><button type="button" class="s" id="bkSave">⬇️ ${esc(t('bkSaveFile'))}</button></div>`
      + `<input type="file" id="bkFile" accept="application/json,.json" hidden>`;
  };
  deps.openDialog('🛟 ' + t('bkT'), '', body());
  wire();
  if (!deps.demo() && driveWanted() && hasDrive()) await fillList();
}

async function fillList(): Promise<void> {
  const c = deps.client();
  const el = $('bkList');
  if (!el) return;
  try {
    files = await listAllBackups(drive());
  } catch {
    el.innerHTML = `<p class="dnote bad">${esc(t('bkListErr'))}</p>`;
    return;
  }
  const mine = files.filter((f) => f.appProperties?.sheet === c?.id);
  if (c) rememberLast(c.id, mine[0]?.createdTime ?? null);
  if ($('bkLast')) $('bkLast').textContent = mine.length ? ' · ' + t('bkLastT', { d: when(mine[0].createdTime) }) : ' · ' + t('bkNone');
  // This sheet's backups first, then other sheets'.
  const order = [...mine, ...files.filter((f) => f.appProperties?.sheet !== c?.id)];
  el.innerHTML = order.length
    ? `<div class="bklist">${order.map((f) => `<div class="bkrow"><div><b>${esc(when(f.createdTime))}</b><span class="lbl">${esc(kindText(f.appProperties?.kind))}${f.appProperties?.sheet !== c?.id ? ' · ' + esc(f.appProperties?.title ?? t('bkOther')) : ''} · ${kb(f.size)}</span></div><button type="button" class="s" data-bk="${esc(f.id)}">${esc(t('bkRestoreB'))}</button></div>`).join('')}</div>`
    : `<p class="dnote">${esc(t('bkNone'))}</p>`;
}

function msg(text: string, bad = false): void {
  const m = $('bkMsg');
  if (!m) return;
  m.textContent = text;
  m.className = 'dnote' + (bad ? ' bad' : ' ok');
}

function saveFile(b: Backup): void {
  const blob = new Blob([JSON.stringify(b)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = backupName(b);
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

function wire(): void {
  $('bkOnB')?.addEventListener('click', async () => {
    try {
      await deps.connectDrive();
      await showBackups();
      if (!hasDrive()) msg(t('bkDeclined'), true);
    } catch (e) {
      msg(t('bkErr', { e: String((e as Error)?.message ?? e) }), true);
    }
  });
  $('bkNow')?.addEventListener('click', async () => {
    const c = deps.client();
    if (!c) return;
    ($('bkNow') as HTMLButtonElement).disabled = true;
    msg('⏳ ' + t('bkWorking'));
    try {
      const f = await backupToDrive(c, drive(), 'manual', version);
      rememberLast(c.id, f.createdTime);
      msg('✅ ' + t('bkDone'));
      await fillList();
    } catch (e) {
      msg(t('bkErr', { e: String((e as Error)?.message ?? e) }), true);
    }
    ($('bkNow') as HTMLButtonElement).disabled = false;
  });
  $('bkSave')?.addEventListener('click', async () => {
    const c = deps.client();
    if (!c) return;
    msg('⏳ ' + t('bkWorking'));
    try {
      const { title, tabs } = await readForBackup(c);
      saveFile(makeBackup(title, tabs, 'manual', version));
      msg('✅ ' + t('bkSaved'));
    } catch (e) {
      msg(t('bkErr', { e: String((e as Error)?.message ?? e) }), true);
    }
  });
  $('bkFileB')?.addEventListener('click', () => $<HTMLInputElement>('bkFile').click());
  $('bkFile')?.addEventListener('change', async () => {
    const f = $<HTMLInputElement>('bkFile').files?.[0];
    if (!f) return;
    try {
      fromFile = parseBackup(await f.text());
      confirmView(fromFile, null);
    } catch {
      msg(t('bkBadFile'), true);
    }
  });
  $('bkList')?.addEventListener('click', async (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-bk]');
    if (!b) return;
    b.disabled = true;
    msg('⏳ ' + t('bkLoadingOne'));
    try {
      const f = files.find((x) => x.id === b.dataset.bk) ?? null;
      confirmView(parseBackup(await drive().download(b.dataset.bk!)), f);
    } catch {
      b.disabled = false;
      msg(t('bkBadFile'), true);
    }
  });
}

/** What's in the backup, and the two ways to restore it. */
function confirmView(b: Backup, f: DriveFile | null): void {
  const tabs = Object.entries(b.tabs).map(([k, v]) => `<li><b>${esc(k)}</b> <span class="lbl">${esc(t('bkRows', { n: Math.max(0, v.length - 1) }))}</span></li>`).join('');
  deps.openDialog('🛟 ' + t('bkRestT'), '',
    `<p><b>${esc(b.sheetTitle)}</b><br><span class="lbl">${esc(when(b.created))} · ${esc(kindText(b.kind))} · v${esc(b.version)}${f ? ' · ' + kb(f.size) : ''}</span></p>`
    + `<ul class="bktabs">${tabs}</ul>`
    + `<div class="dlg-btns"><button type="button" id="bkNew">🆕 ${esc(t('bkToNew'))}</button></div><p class="dnote">${esc(t('bkToNewN'))}</p>`
    + `<div class="dlg-btns"><button type="button" class="s bad" id="bkOver">⚠️ ${esc(t('bkOver'))}</button></div><p class="dnote">${esc(t('bkOverN'))}</p>`
    + `<div id="bkMsg" class="dnote" aria-live="polite"></div>`
    + `<div class="dlg-btns"><button type="button" class="s" id="bkBack">← ${esc(t('bkBack'))}</button></div>`);
  $('bkBack').addEventListener('click', () => void showBackups());
  $('bkNew').addEventListener('click', async () => {
    ($('bkNew') as HTMLButtonElement).disabled = true;
    msg('⏳ ' + t('bkRestoring'));
    try {
      const day = new Date().toISOString().slice(0, 10);
      const id = await restoreToNew(() => getToken()?.accessToken ?? null, b, `${b.sheetTitle} (${t('bkRestored')} ${day})`);
      msg('✅ ' + t('bkNewDone'));
      deps.openSheet(id, `${t('bkRestored')} ${day}`);
    } catch (e) {
      ($('bkNew') as HTMLButtonElement).disabled = false;
      msg(t('bkErr', { e: String((e as Error)?.message ?? e) }), true);
    }
  });
  $('bkOver').addEventListener('click', async () => {
    const c = deps.client();
    if (!c || !confirm(t('bkOverQ'))) return;
    ($('bkOver') as HTMLButtonElement).disabled = true;
    msg('⏳ ' + t('bkRestoring'));
    try {
      // A copy of how the sheet is now comes first: to Drive, or else to the phone.
      if (hasDrive()) rememberLast(c.id, (await backupToDrive(c, drive(), 'pre-restore', version)).createdTime);
      else {
        const { title, tabs } = await readForBackup(c);
        saveFile(makeBackup(title, tabs, 'pre-restore', version));
      }
      await restoreOver(c, b);
      msg('✅ ' + t('bkOverDone'));
      await deps.reload();
    } catch (e) {
      ($('bkOver') as HTMLButtonElement).disabled = false;
      msg(t('bkErr', { e: String((e as Error)?.message ?? e) }), true);
    }
  });
}

export function initBackups(d: BackupDeps, appVersion: string): void {
  deps = d;
  version = appVersion;
  $('bkBtn').addEventListener('click', () => void showBackups());
}
