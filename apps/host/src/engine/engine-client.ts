import https from 'node:https';

/**
 * Small helper that lets FORGE drive the separate streaming engine running on this same PC.
 * FORGE only talks to the engine's local web API. Credits and license terms are in THIRD_PARTY_NOTICES.md.
 * Written from the engine's documented API and tested against a fake server only.
 */

export interface EngineResponse { status: number; body: string }
export interface EngineRequest {
  method: 'GET' | 'POST';
  host: string;
  port: number;
  path: string;
  headers: Record<string, string>;
  body?: string;
  timeoutMs: number;
}
export type EngineRequestFn = (request: EngineRequest) => Promise<EngineResponse>;

export interface EngineOptions {
  username: string;
  password: string;
  /** The engine's web/API port. Default 47990. */
  port?: number;
  /** Must be this PC. The engine's certificate is self-signed, so only local addresses are allowed. */
  host?: string;
  timeoutMs?: number;
  request?: EngineRequestFn;
}

export type EngineStatus = 'not_running' | 'bad_login' | 'unexpected_reply' | 'ready';

export interface GameToSync { name: string; exePath: string }
export interface SyncResult { added: string[]; skipped: string[]; failed: string[] }

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1']);
const PIN = /^\d{4}$/;
const WINDOWS_EXE = /^(?:[A-Za-z]:[\\/]|\\\\)[^\0<>"|?*]+\.exe$/i;
const MAX_GAMES = 200;

/** HTTPS request to the local engine. Certificate checks are off only because the host is forced to be local. */
export const defaultEngineRequest: EngineRequestFn = request => new Promise((resolve, reject) => {
  const req = https.request({
    host: request.host, port: request.port, path: request.path, method: request.method,
    headers: request.body === undefined ? request.headers : { ...request.headers, 'Content-Length': String(Buffer.byteLength(request.body)) },
    rejectUnauthorized: false, timeout: request.timeoutMs
  }, res => {
    const chunks: Buffer[] = [];
    let size = 0;
    res.on('data', (chunk: Buffer) => { size += chunk.length; if (size <= 2_000_000) chunks.push(chunk); });
    res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
  });
  req.on('timeout', () => req.destroy(new Error('The streaming engine did not answer in time')));
  req.on('error', reject);
  if (request.body !== undefined) req.write(request.body);
  req.end();
});

function cleanName(value: string): string {
  return value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 100);
}

function folderOf(exePath: string): string {
  const cut = Math.max(exePath.lastIndexOf('\\'), exePath.lastIndexOf('/'));
  return cut > 0 ? exePath.slice(0, cut) : '';
}

export class EngineClient {
  private readonly host: string;
  private readonly port: number;
  private readonly auth: string;
  private readonly timeoutMs: number;
  private readonly send: EngineRequestFn;

  constructor(options: EngineOptions) {
    this.host = (options.host ?? '127.0.0.1').toLowerCase();
    if (!LOOPBACK.has(this.host)) throw new Error('FORGE only talks to a streaming engine running on this PC');
    this.port = Number.isInteger(options.port) && options.port! > 0 && options.port! < 65536 ? options.port! : 47990;
    if (!options.username || !options.password) throw new Error('Streaming engine username and password are required');
    this.auth = 'Basic ' + Buffer.from(`${options.username}:${options.password}`, 'utf8').toString('base64');
    this.timeoutMs = options.timeoutMs ?? 8000;
    this.send = options.request ?? defaultEngineRequest;
  }

  private call(method: 'GET' | 'POST', path: string, json?: unknown): Promise<EngineResponse> {
    const headers: Record<string, string> = { Authorization: this.auth, Accept: 'application/json' };
    const body = json === undefined ? undefined : JSON.stringify(json);
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    return this.send({ method, host: this.host, port: this.port, path, headers, body, timeoutMs: this.timeoutMs });
  }

  async status(): Promise<EngineStatus> {
    try {
      const res = await this.call('GET', '/api/apps');
      if (res.status === 401 || res.status === 403) return 'bad_login';
      return res.status === 200 ? 'ready' : 'unexpected_reply';
    } catch { return 'not_running'; }
  }

  /** Enter the 4-digit PIN the phone's player shows, so the engine accepts that phone. */
  async submitPin(pin: string, deviceName: string): Promise<boolean> {
    if (!PIN.test(pin)) throw new Error('The PIN is 4 digits');
    const name = cleanName(deviceName) || 'Phone';
    const res = await this.call('POST', '/api/pin', { pin, name });
    if (res.status === 401 || res.status === 403) throw new Error('Streaming engine login was refused');
    if (res.status !== 200) return false;
    try { return JSON.parse(res.body)?.status === true; } catch { return false; }
  }

  async listApps(): Promise<string[]> {
    const res = await this.call('GET', '/api/apps');
    if (res.status === 401 || res.status === 403) throw new Error('Streaming engine login was refused');
    if (res.status !== 200) throw new Error('The streaming engine could not list its apps');
    let parsed: unknown;
    try { parsed = JSON.parse(res.body); } catch { throw new Error('The streaming engine sent an unreadable app list'); }
    const apps = (parsed as { apps?: unknown })?.apps;
    if (!Array.isArray(apps)) return [];
    return apps.map(app => (app && typeof (app as { name?: unknown }).name === 'string' ? (app as { name: string }).name : '')).filter(Boolean);
  }

  /** Adds FORGE library games to the engine's app list. Games that are already there are left alone. */
  async syncGames(games: GameToSync[]): Promise<SyncResult> {
    const result: SyncResult = { added: [], skipped: [], failed: [] };
    const existing = new Set((await this.listApps()).map(name => name.toLowerCase()));
    for (const game of games.slice(0, MAX_GAMES)) {
      const name = cleanName(String(game?.name ?? ''));
      const exePath = typeof game?.exePath === 'string' ? game.exePath.trim() : '';
      if (!name || !WINDOWS_EXE.test(exePath)) { result.failed.push(name || '(unnamed)'); continue; }
      if (existing.has(name.toLowerCase())) { result.skipped.push(name); continue; }
      try {
        const res = await this.call('POST', '/api/apps', {
          index: -1, name, cmd: `"${exePath}"`, 'working-dir': folderOf(exePath), 'image-path': '',
          output: '', 'exclude-global-prep-cmd': false, elevated: false, 'auto-detach': true, 'wait-all': true,
          'exit-timeout': 5, 'prep-cmd': [], detached: []
        });
        if (res.status === 200) { result.added.push(name); existing.add(name.toLowerCase()); } else result.failed.push(name);
      } catch { result.failed.push(name); }
    }
    return result;
  }
}
