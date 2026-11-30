import { describe, expect, it } from 'vitest';
import { backupName, BackupError, makeBackup, monthlyDue, parseBackup, toDelete } from '../src/sheets/backup';
import type { DriveFile } from '../src/sheets/drive';

// Made-up tabs.
const tabs = { Settings: [['key', 'value'], ['USD', 3.7], [], []], Holdings: [['id', 'name', '', ''], ['H1', 'Fund', 1000, '=B2*2']] };

describe('backup file', () => {
  const b = makeBackup('My sheet', tabs, 'monthly', '9.9.9', new Date(2026, 10, 30, 14, 5));
  it('keeps every tab as typed, trimming empty ends', () => {
    expect(b.tabs.Settings).toEqual([['key', 'value'], ['USD', 3.7]]);
    expect(b.tabs.Holdings[0]).toEqual(['id', 'name']);
    expect(b.tabs.Holdings[1][3]).toBe('=B2*2');
    expect(backupName(b)).toBe('Finance Planner backup 2026-11-30 1405 monthly - My sheet.json');
  });
  it('reads back, and refuses anything else', () => {
    expect(parseBackup(JSON.stringify(b))).toEqual(b);
    expect(() => parseBackup('nope')).toThrow(BackupError);
    expect(() => parseBackup(JSON.stringify({ app: 'other', format: 1, tabs: {} }))).toThrow(BackupError);
    expect(() => parseBackup(JSON.stringify({ ...b, tabs: { Settings: [] } }))).toThrow(BackupError);
  });
});

describe('backup schedule', () => {
  const f = (id: string, iso: string, kind: string): DriveFile => ({ id, name: id, createdTime: iso, appProperties: { kind } });
  it('monthly: due when nothing was made this calendar month', () => {
    expect(monthlyDue([], new Date(2026, 10, 30))).toBe(true);
    expect(monthlyDue([f('a', new Date(2026, 9, 31, 12).toISOString(), 'monthly')], new Date(2026, 10, 1, 9))).toBe(true);
    expect(monthlyDue([f('a', new Date(2026, 10, 2, 12).toISOString(), 'import')], new Date(2026, 10, 30))).toBe(false);
  });
  it('keeps 12 monthly, 1 import, 10 by hand, 3 before a restore; deletes the oldest beyond', () => {
    const files: DriveFile[] = [];
    for (let m = 0; m < 14; m++) files.push(f('m' + m, new Date(2025, m, 1).toISOString(), 'monthly'));
    files.push(f('i1', '2026-01-01T00:00:00Z', 'import'), f('i2', '2026-02-01T00:00:00Z', 'import'));
    expect(toDelete(files).map((x) => x.id).sort()).toEqual(['i1', 'm0', 'm1']);
  });
});
