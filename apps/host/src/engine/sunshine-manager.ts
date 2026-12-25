import { spawn, execFile, type ChildProcess } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { access, mkdir, writeFile } from 'node:fs/promises';

/**
 * Runs the Sunshine streaming engine as a hidden background program owned by FORGE.
 * The person never opens Sunshine: FORGE makes the login, starts it, and stops it when FORGE quits.
 * Sunshine is GPL-3.0 and runs as its own program (not linked into FORGE). See THIRD_PARTY_NOTICES.md.
 * NOT TESTED against a real Sunshine yet: check the command-line order against `sunshine.exe --help`.
 */

export interface EngineLogin { username: string; password: string }
export interface LoginStore { load(): Promise<EngineLogin | null>; save(login: EngineLogin): Promise<void> }
export type SunshineState = 'missing' | 'stopped' | 'starting' | 'running' | 'external';

export interface SunshineOptions {
  /** Places to look for sunshine.exe, best first (the copy shipped inside FORGE comes first). */
  exeCandidates: string[];
  /** FORGE-owned folder for Sunshine's settings and state. */
  dataDir: string;
  loginStore: LoginStore;
  /** Name the phone's player shows for this PC. */
  displayName?: string;
  /** Let Sunshine open its own router ports (UPnP) so the phone can reach the PC away from home. */
  openRouterPorts?: boolean;
  webPort?: number;
  log?: (event: string, fields?: Record<string, unknown>) => void;
}

export function buildSunshineConfig(options: { name: string; upnp: boolean }): string {
  const name = options.name.replace(/[\r\n=#]/g, ' ').trim().slice(0, 60) || 'FORGE PC';
  return [
    '# Written by FORGE. Changes here are overwritten every time FORGE starts.',
    `sunshine_name = ${name}`,
    `upnp = ${options.upnp ? 'enabled' : 'disabled'}`,
    'origin_web_ui_allowed = pc',      // the engine's web page answers only on this PC
    'origin_pin_allowed = pc',
    'min_log_level = 2',
    ''
  ].join('\n');
}

export function makeLogin(): EngineLogin {
  return { username: 'forge', password: randomBytes(24).toString('base64url') };
}

const probe = (port: number): Promise<boolean> => new Promise(resolve => {
  const s = net.connect({ host: '127.0.0.1', port });
  const done = (v: boolean) => { s.destroy(); resolve(v); };
  s.setTimeout(800, () => done(false));
  s.once('connect', () => done(true));
  s.once('error', () => done(false));
});

export class SunshineManager {
  private child: ChildProcess | null = null;
  private current: SunshineState = 'stopped';
  private exe: string | null = null;
  private readonly webPort: number;

  constructor(private readonly opts: SunshineOptions) { this.webPort = opts.webPort ?? 47990; }

  get state(): SunshineState { return this.current; }
  get installedPath(): string | null { return this.exe; }

  private async locate(): Promise<string | null> {
    for (const candidate of this.opts.exeCandidates) {
      try { await access(candidate); return candidate; } catch { /* try next */ }
    }
    return null;
  }

  private run(exe: string, args: string[]): Promise<void> {
    return new Promise((resolve, reject) => {
      execFile(exe, args, { cwd: path.dirname(exe), windowsHide: true, timeout: 20_000 }, error => error ? reject(error) : resolve());
    });
  }

  /** Makes sure Sunshine has a login only FORGE knows. Returns it so FORGE can use the engine's local API. */
  async ensureLogin(exe: string, confPath: string): Promise<EngineLogin> {
    const saved = await this.opts.loginStore.load();
    if (saved) return saved;
    const login = makeLogin();
    await this.run(exe, ['--creds', login.username, login.password, confPath]);
    await this.opts.loginStore.save(login);
    return login;
  }

  /** Starts Sunshine hidden. Safe to call twice. Returns the state it ended in. */
  async start(): Promise<SunshineState> {
    if (this.current === 'running' || this.current === 'starting') return this.current;
    const exe = await this.locate();
    this.exe = exe;
    if (!exe) { this.current = 'missing'; return this.current; }
    // Someone already runs their own Sunshine: leave it alone instead of starting a second one that cannot bind the ports.
    if (await probe(this.webPort)) { this.current = 'external'; this.opts.log?.('sunshine_external'); return this.current; }

    await mkdir(this.opts.dataDir, { recursive: true });
    const confPath = path.join(this.opts.dataDir, 'sunshine.conf');
    await writeFile(confPath, buildSunshineConfig({ name: this.opts.displayName ?? 'FORGE PC', upnp: this.opts.openRouterPorts !== false }), 'utf8');
    await this.ensureLogin(exe, confPath);

    this.current = 'starting';
    const child = spawn(exe, [confPath], { cwd: path.dirname(exe), windowsHide: true, stdio: 'ignore' });
    this.child = child;
    child.once('exit', code => {
      this.opts.log?.('sunshine_exit', { code });
      if (this.child === child) { this.child = null; this.current = 'stopped'; }
    });
    child.once('error', error => {
      this.opts.log?.('sunshine_error', { error: String(error).slice(0, 200) });
      if (this.child === child) { this.child = null; this.current = 'stopped'; }
    });
    for (let i = 0; i < 40 && this.child === child; i++) {   // wait up to ~10 s for its local web port
      if (await probe(this.webPort)) { this.current = 'running'; return this.current; }
      await new Promise(r => setTimeout(r, 250));
    }
    if (this.child === child && this.current === 'starting') this.current = 'stopped';
    return this.current;
  }

  async stop(): Promise<void> {
    const child = this.child;
    this.child = null;
    if (this.current !== 'external') this.current = this.exe ? 'stopped' : 'missing';
    if (!child || child.exitCode !== null) return;
    child.kill();
    await new Promise<void>(resolve => { const t = setTimeout(resolve, 3000); child.once('exit', () => { clearTimeout(t); resolve(); }); });
  }
}
