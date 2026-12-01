// Google Drive, for backups (SPEC v1.43). Uses the drive.file scope: the app sees only files it created itself.

const API = 'https://www.googleapis.com/drive/v3/files';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
export const FOLDER_NAME = 'Finance Planner backups';

export interface DriveFile {
  id: string;
  name: string;
  createdTime: string;
  size?: string;
  appProperties?: Record<string, string>;
}

export class DriveError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export class DriveClient {
  constructor(private token: () => string | null) {}

  private async call(url: string, init: RequestInit = {}): Promise<Response> {
    const t = this.token();
    if (!t) throw new DriveError(401, 'not signed in');
    let r: Response;
    try {
      r = await fetch(url, { ...init, headers: { Authorization: 'Bearer ' + t, ...(init.headers ?? {}) } });
    } catch (e) {
      throw new DriveError(0, String(e));
    }
    if (!r.ok) {
      let msg = r.statusText;
      try {
        msg = ((await r.json()) as { error?: { message?: string } }).error?.message ?? msg;
      } catch {
        /* ignore */
      }
      throw new DriveError(r.status, msg);
    }
    return r;
  }

  /** Files the app made that match a Drive query, newest first. */
  async list(q: string): Promise<DriveFile[]> {
    const p = new URLSearchParams({ q: q + ' and trashed = false', fields: 'files(id,name,createdTime,size,appProperties)', orderBy: 'createdTime desc', pageSize: '200', spaces: 'drive' });
    return ((await (await this.call(API + '?' + p.toString())).json()) as { files?: DriveFile[] }).files ?? [];
  }

  /** The backups folder, made the first time. */
  async folder(): Promise<string> {
    const found = await this.list(`mimeType = 'application/vnd.google-apps.folder' and appProperties has { key='fpFolder' and value='1' }`);
    if (found.length) return found[0].id;
    const r = await this.call(API + '?fields=id', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: FOLDER_NAME, mimeType: 'application/vnd.google-apps.folder', appProperties: { fpFolder: '1' } }),
    });
    return ((await r.json()) as { id: string }).id;
  }

  /** Uploads a JSON file into a folder (one multipart request). */
  async upload(name: string, folderId: string, appProperties: Record<string, string>, content: string): Promise<DriveFile> {
    const b = 'fpb' + Math.random().toString(36).slice(2);
    const meta = { name, parents: [folderId], mimeType: 'application/json', appProperties };
    const body = `--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${b}\r\nContent-Type: application/json\r\n\r\n${content}\r\n--${b}--`;
    const r = await this.call(UPLOAD + '?uploadType=multipart&fields=id,name,createdTime,size,appProperties', { method: 'POST', headers: { 'Content-Type': 'multipart/related; boundary=' + b }, body });
    return (await r.json()) as DriveFile;
  }

  async download(id: string): Promise<string> {
    return (await this.call(API + '/' + encodeURIComponent(id) + '?alt=media')).text();
  }

  async remove(id: string): Promise<void> {
    await this.call(API + '/' + encodeURIComponent(id), { method: 'DELETE' });
  }
}
