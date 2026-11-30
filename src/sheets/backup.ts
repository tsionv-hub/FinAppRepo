// Backups (SPEC v1.43): a light JSON copy of every tab of the sheet, formulas included, kept in a Drive folder
// ("Finance Planner backups") or saved to the phone; and restoring one into a new sheet or over this one.
// Monthly (the first load of each calendar month), after a Delta import, before a restore, or by hand.

import type { Cell, Rows } from '../model/parse';
import { a1, SheetsClient } from './api';
import { DriveClient, type DriveFile } from './drive';
import { HISTORY_TAB } from './history';

export type BackupKind = 'monthly' | 'import' | 'manual' | 'pre-restore';

export interface Backup {
  app: 'finance-planner';
  format: 1;
  /** ISO time it was made. */
  created: string;
  version: string;
  kind: BackupKind;
  sheetTitle: string;
  /** Every tab, as typed (formulas as their text), in the sheet's order. */
  tabs: Record<string, Rows>;
}

export class BackupError extends Error {}

/** How many of each kind to keep per sheet; older ones are deleted after a new backup. */
export const KEEP: Record<BackupKind, number> = { monthly: 12, import: 1, manual: 10, 'pre-restore': 3 };

export function makeBackup(title: string, tabs: Record<string, Rows>, kind: BackupKind, version: string, now = new Date()): Backup {
  // Trailing empty cells and rows add nothing.
  const trim = (rows: Rows) => {
    const out = rows.map((r) => {
      const x = [...r];
      while (x.length && (x[x.length - 1] == null || x[x.length - 1] === '')) x.pop();
      return x;
    });
    while (out.length && !out[out.length - 1].length) out.pop();
    return out;
  };
  return { app: 'finance-planner', format: 1, created: now.toISOString(), version, kind, sheetTitle: title, tabs: Object.fromEntries(Object.entries(tabs).map(([k, v]) => [k, trim(v)])) };
}

/** Reads a backup file; throws BackupError when it isn't one. */
export function parseBackup(text: string): Backup {
  let j: unknown;
  try {
    j = JSON.parse(text);
  } catch {
    throw new BackupError('not JSON');
  }
  const b = j as Partial<Backup>;
  if (!b || b.app !== 'finance-planner' || b.format !== 1 || !b.tabs || typeof b.tabs !== 'object') throw new BackupError('not a Finance Planner backup');
  for (const [k, v] of Object.entries(b.tabs)) if (!k || !Array.isArray(v) || v.some((r) => !Array.isArray(r))) throw new BackupError('bad tab ' + k);
  if (!b.tabs.Holdings || !b.tabs.Settings) throw new BackupError('no Holdings or Settings tab');
  return b as Backup;
}

/** "Finance Planner backup 2026-11-30 1405 monthly - My sheet.json" */
export function backupName(b: Backup): string {
  const d = new Date(b.created);
  const p = (n: number) => String(n).padStart(2, '0');
  const t = b.sheetTitle.replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 60);
  return `Finance Planner backup ${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}${p(d.getMinutes())} ${b.kind}${t ? ' - ' + t : ''}.json`;
}

/** The first load of a calendar month makes the monthly backup (any backup made this month counts). */
export function monthlyDue(files: DriveFile[], now: Date): boolean {
  return !files.some((f) => {
    const d = new Date(f.createdTime);
    return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth();
  });
}

/** Backups of one sheet beyond what KEEP allows (oldest first to go). */
export function toDelete(files: DriveFile[]): DriveFile[] {
  const out: DriveFile[] = [];
  for (const kind of Object.keys(KEEP) as BackupKind[]) {
    const mine = files.filter((f) => (f.appProperties?.kind ?? 'manual') === kind).sort((a, b) => b.createdTime.localeCompare(a.createdTime));
    out.push(...mine.slice(KEEP[kind]));
  }
  return out;
}

/** Every tab of the sheet as typed (formulas as text, dates as shown), for a backup. */
export async function readForBackup(c: SheetsClient): Promise<{ title: string; tabs: Record<string, Rows> }> {
  const meta = await c.meta();
  const got = meta.tabs.length ? await c.batchGetFormulas(meta.tabs.map((t) => a1(t))) : [];
  return { title: meta.title, tabs: Object.fromEntries(meta.tabs.map((t, i) => [t, got[i] ?? []])) };
}

const forSheet = (id: string) => `appProperties has { key='fpBackup' and value='1' } and appProperties has { key='sheet' and value='${id.replace(/'/g, '')}' }`;

/** This sheet's backups in Drive, newest first. */
export function listBackups(d: DriveClient, sheetId: string): Promise<DriveFile[]> {
  return d.list(forSheet(sheetId));
}

/** All the app's backups in Drive (any sheet), newest first. */
export function listAllBackups(d: DriveClient): Promise<DriveFile[]> {
  return d.list(`appProperties has { key='fpBackup' and value='1' }`);
}

/** Makes a backup of the sheet in Drive, then deletes this sheet's backups beyond KEEP. */
export async function backupToDrive(c: SheetsClient, d: DriveClient, kind: BackupKind, version: string): Promise<DriveFile> {
  const { title, tabs } = await readForBackup(c);
  const b = makeBackup(title, tabs, kind, version);
  const folder = await d.folder();
  const f = await d.upload(backupName(b), folder, { fpBackup: '1', sheet: c.id, kind, title: title.slice(0, 80) }, JSON.stringify(b));
  try {
    for (const old of toDelete(await listBackups(d, c.id))) await d.remove(old.id);
  } catch {
    /* Tidying up can wait for the next backup. */
  }
  return f;
}

/** The writes that put a backup's tabs into a sheet: History as typed (RAW, its dates are text), the rest as if typed by hand. */
function writes(b: Backup): { entered: { range: string; values: Rows }[]; raw: { range: string; values: Rows }[] } {
  const entered: { range: string; values: Rows }[] = [];
  const raw: { range: string; values: Rows }[] = [];
  for (const [t, rows] of Object.entries(b.tabs)) {
    if (!rows.length) continue;
    (t === HISTORY_TAB ? raw : entered).push({ range: a1(t, 'A1'), values: rows.map((r) => r.map((v: Cell) => (v == null ? '' : v))) });
  }
  return { entered, raw };
}

/** Restores into a new sheet (same tabs); returns its ID. */
export async function restoreToNew(token: () => string | null, b: Backup, title: string): Promise<string> {
  const id = await SheetsClient.create(token, title, Object.keys(b.tabs));
  const c = new SheetsClient(id, token);
  const w = writes(b);
  await c.batchUpdate(w.entered);
  if (w.raw.length) await c.batchUpdate(w.raw, true);
  return id;
}

/** Restores over this sheet: each tab in the backup is cleared and rewritten (made if missing). Other tabs are left alone. */
export async function restoreOver(c: SheetsClient, b: Backup): Promise<void> {
  const meta = await c.meta();
  const tabs = Object.keys(b.tabs);
  await c.addTabs(tabs.filter((t) => !meta.tabs.includes(t)));
  await c.batchClear(tabs.map((t) => a1(t)));
  const w = writes(b);
  await c.batchUpdate(w.entered);
  if (w.raw.length) await c.batchUpdate(w.raw, true);
}
