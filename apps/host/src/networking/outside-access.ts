import net from 'node:net';
import dgram from 'node:dgram';
import http from 'node:http';
import https from 'node:https';
import { createHmac, randomBytes } from 'node:crypto';

/** What the relay's connection code holds. The secret proves this PC to the relay; it is never sent over the network. */
export interface OutsideAccess {
  host: string;
  publicPort: number;
  tunnelPort: number;
  secret: string;
  turn?: { url: string; username: string; credential: string };
}

const HOST_RE = /^(?:[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?|\d{1,3}(?:\.\d{1,3}){3})$/i;
const port = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 65535;

/** Parse the code printed by the relay ("FORGE-..."). Returns null for anything malformed. */
export function parseOutsideCode(raw: string): OutsideAccess | null {
  try {
    const text = raw.trim();
    if (!text.startsWith('FORGE-') || text.length > 2048) return null;
    const j = JSON.parse(Buffer.from(text.slice(6), 'base64url').toString('utf8')) as Record<string, unknown>;
    if (j.v !== 1 || typeof j.h !== 'string' || !HOST_RE.test(j.h) || !port(j.p) || !port(j.t) || typeof j.s !== 'string' || j.s.length < 16 || j.s.length > 256) return null;
    const out: OutsideAccess = { host: j.h, publicPort: j.p, tunnelPort: j.t, secret: j.s };
    const t = j.turn as Record<string, unknown> | undefined;
    if (t && typeof t.url === 'string' && /^turns?:[^\s]{1,240}$/i.test(t.url) && typeof t.username === 'string' && typeof t.credential === 'string' && t.username && t.credential) {
      out.turn = { url: t.url, username: t.username.slice(0, 256), credential: t.credential.slice(0, 1024) };
    }
    return out;
  } catch { return null; }
}

const proof = (secret: string, text: string) => createHmac('sha256', secret).update(text).digest('hex');

/** Reads exactly one line from a socket and hands any extra bytes back to it. */
function readLine(sock: net.Socket, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    let buf = Buffer.alloc(0);
    const timer = setTimeout(() => { cleanup(); reject(new Error('timeout')); }, timeoutMs);
    const onData = (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      if (buf.length > 512) { cleanup(); reject(new Error('line too long')); return; }
      const nl = buf.indexOf(0x0a);
      if (nl < 0) return;
      cleanup();
      sock.pause(); // nothing may flow until the next reader (or a pipe) is attached
      const rest = buf.subarray(nl + 1);
      if (rest.length) sock.unshift(rest);
      resolve(buf.subarray(0, nl).toString('latin1').trim());
    };
    const onEnd = () => { cleanup(); reject(new Error('closed')); };
    const cleanup = () => { clearTimeout(timer); sock.off('data', onData); sock.off('close', onEnd); sock.off('error', onEnd); };
    sock.on('data', onData); sock.once('close', onEnd); sock.once('error', onEnd);
    sock.resume();
  });
}

export interface OutsideTunnelHooks {
  /** Port of the local signaling server, or null if it is not running. */
  localPort: () => number | null;
  log?: (event: string, detail?: Record<string, unknown>) => void;
}

/**
 * Keeps one outgoing connection to the relay. When a phone knocks, the relay asks for a fresh connection,
 * and this joins it to the local signaling server. The phone's pinned certificate still decides who it is talking to.
 */
export class OutsideTunnel {
  private control: net.Socket | null = null;
  private stopped = true;
  private retry = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly links = new Set<net.Socket>();
  connected = false;

  constructor(private readonly access: OutsideAccess, private readonly hooks: OutsideTunnelHooks) {}

  start(): void { if (!this.stopped) return; this.stopped = false; void this.connect(); }

  stop(): void {
    this.stopped = true; this.connected = false;
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    this.control?.destroy(); this.control = null;
    for (const s of this.links) s.destroy();
    this.links.clear();
  }

  private log(event: string, detail?: Record<string, unknown>) { this.hooks.log?.(event, detail); }

  private again(): void {
    this.connected = false;
    if (this.stopped || this.timer) return;
    const delay = Math.min(30_000, 1_000 * 2 ** Math.min(this.retry++, 5));
    this.timer = setTimeout(() => { this.timer = null; void this.connect(); }, delay);
  }

  private async connect(): Promise<void> {
    if (this.stopped) return;
    const sock = net.connect({ host: this.access.host, port: this.access.tunnelPort });
    this.control = sock;
    sock.setNoDelay(true); sock.setKeepAlive(true, 15_000);
    sock.on('error', () => sock.destroy());
    sock.once('close', () => { if (this.control === sock) { this.control = null; this.log('outside_disconnected'); this.again(); } });
    try {
      await new Promise<void>((res, rej) => { sock.once('connect', res); sock.once('error', rej); });
      const hello = (await readLine(sock, 5_000)).split(' ');
      if (hello[0] !== 'FORGE-RELAY' || hello[1] !== '1' || !/^[a-f0-9]{32}$/.test(hello[2] ?? '')) throw new Error('not a FORGE relay');
      sock.write(`CONTROL ${proof(this.access.secret, `control:${hello[2]}`)}\n`);
      if ((await readLine(sock, 5_000)) !== 'OK') throw new Error('relay refused this PC');
      this.connected = true; this.retry = 0;
      this.log('outside_connected', { relay: this.access.host });
      for (;;) {
        const line = await readLine(sock, 60_000); // the relay pings every 20 s
        const m = /^OPEN ([a-f0-9]{16})$/.exec(line);
        if (m) void this.link(m[1]!);
      }
    } catch (error) {
      if (!this.stopped) this.log('outside_connect_failed', { error: error instanceof Error ? error.message : String(error) });
      sock.destroy();
    }
  }

  /** One phone: open a new connection to the relay, prove who we are, then join it to the local server. */
  private async link(id: string): Promise<void> {
    const local = this.hooks.localPort();
    if (!local || this.links.size >= 16) { this.log('outside_phone_refused', { reason: local ? 'busy' : 'local_server_off' }); return; }
    const up = net.connect({ host: this.access.host, port: this.access.tunnelPort });
    const down = net.connect({ host: '127.0.0.1', port: local });
    this.links.add(up); this.links.add(down);
    const end = () => { up.destroy(); down.destroy(); this.links.delete(up); this.links.delete(down); };
    up.on('error', end); down.on('error', end); up.once('close', end); down.once('close', end);
    // Listen for both connections at once: either can finish connecting while we wait for the other.
    const connected = (s: net.Socket) => new Promise<void>((res, rej) => { s.once('connect', res); s.once('error', rej); });
    const bothUp = Promise.all([connected(up), connected(down)]);
    try {
      await bothUp;
      down.pause();
      const hello = (await readLine(up, 5_000)).split(' ');
      if (hello[0] !== 'FORGE-RELAY' || !/^[a-f0-9]{32}$/.test(hello[2] ?? '')) throw new Error('bad greeting');
      up.write(`DATA ${id} ${proof(this.access.secret, `data:${id}:${hello[2]}`)}\n`);
      up.setNoDelay(true); down.setNoDelay(true);
      up.pipe(down); down.pipe(up);
      down.resume();
    } catch { end(); }
  }
}

// ---------------------------------------------------------------------------------------------
// Direct access: no relay and no server. FORGE asks the home router to open the signaling port
// (UPnP), finds the home internet address (STUN) and checks that the address is really reachable
// from outside. The video then goes phone <-> PC directly (WebRTC), not through anything.
// ---------------------------------------------------------------------------------------------

export type DirectState = 'idle' | 'checking' | 'ready' | 'no_router_help' | 'router_refused' | 'shared_address' | 'no_internet';
export interface DirectStatus {
  state: DirectState;
  /** "name-or-ip:port" the phone should use from outside, when state is "ready". */
  address: string | null;
  /** Plain-language result for the person using the app. */
  message: string;
  publicIp: string | null;
}

export interface DirectAccessOptions {
  /** Port of the local signaling server, or null if it is not running. */
  localPort: () => number | null;
  /** This PC's IPv4 addresses on the home network. */
  lanAddresses: () => string[];
  /** Optional free DuckDNS name, so the address survives the provider changing the home IP. */
  duckdns?: { name: string; token: string } | null;
  log?: (event: string, detail?: Record<string, unknown>) => void;
  /** Test hooks. */
  ssdpAddress?: string; ssdpPort?: number; stunServers?: { host: string; port: number }[]; allowLoopback?: boolean; stepTimeoutMs?: number;
}

const GATEWAY_TARGETS = [
  'urn:schemas-upnp-org:device:InternetGatewayDevice:1',
  'urn:schemas-upnp-org:device:InternetGatewayDevice:2',
  'urn:schemas-upnp-org:service:WANIPConnection:1'
];
const DEFAULT_STUN = [{ host: 'stun.l.google.com', port: 19302 }, { host: 'stun.cloudflare.com', port: 3478 }];
const LEASE_SECONDS = 3600;
const REFRESH_MS = 20 * 60_000;

function ipv4(value: string): number[] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(value);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  return parts.every(n => n <= 255) ? parts : null;
}
/** True for an address that anyone on the internet can reach (not home, not loopback, not provider-shared 100.64/10). */
export function isPublicIPv4(value: string): boolean {
  const p = ipv4(value); if (!p) return false;
  const [a, b] = p as [number, number];
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  if (a === 169 && b === 254) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  return true;
}
function isHomeIPv4(value: string, allowLoopback: boolean): boolean {
  const p = ipv4(value); if (!p) return false;
  const [a, b] = p as [number, number];
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (allowLoopback && a === 127);
}

function httpRequest(url: URL, init: { method: 'GET' | 'POST'; headers?: Record<string, string>; body?: string }, timeoutMs: number): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const lib = url.protocol === 'https:' ? https : http;
    const req = lib.request(url, { method: init.method, headers: init.headers, timeout: timeoutMs }, res => {
      const chunks: Buffer[] = []; let size = 0;
      res.on('data', (c: Buffer) => { size += c.length; if (size > 262_144) { req.destroy(new Error('response too large')); return; } chunks.push(c); });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    if (init.body) req.write(init.body);
    req.end();
  });
}

function ssdpFind(localAddress: string, target: string, port: number, timeoutMs: number): Promise<string[]> {
  return new Promise(resolve => {
    const found = new Set<string>();
    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    let finished = false;
    const done = () => { if (finished) return; finished = true; try { sock.close(); } catch { /* closed */ } resolve([...found]); };
    sock.on('error', done);
    sock.on('message', msg => {
      const m = /^location:\s*(http:\/\/\S+)/im.exec(msg.toString('latin1'));
      if (m && found.size < 8) found.add(m[1]!);
    });
    sock.bind(0, localAddress, () => {
      try { sock.setMulticastTTL(2); sock.setMulticastInterface(localAddress); } catch { /* not a multicast interface */ }
      for (const st of GATEWAY_TARGETS) {
        const text = `M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: "ssdp:discover"\r\nMX: 2\r\nST: ${st}\r\n\r\n`;
        sock.send(text, port, target, () => undefined);
      }
      setTimeout(done, timeoutMs).unref?.();
    });
  });
}

interface Gateway { control: URL; service: string; localAddress: string }

const xmlEscape = (v: string | number) => String(v).replace(/[<>&"']/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c] as string));

async function soap(gw: Gateway, action: string, args: Record<string, string | number>, timeoutMs: number): Promise<{ ok: boolean; body: string; code: number | null }> {
  const inner = Object.entries(args).map(([k, v]) => `<${k}>${xmlEscape(v)}</${k}>`).join('');
  const body = `<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body><u:${action} xmlns:u="${gw.service}">${inner}</u:${action}></s:Body></s:Envelope>`;
  try {
    const res = await httpRequest(gw.control, { method: 'POST', headers: { 'Content-Type': 'text/xml; charset="utf-8"', SOAPACTION: `"${gw.service}#${action}"`, 'Content-Length': String(Buffer.byteLength(body)) }, body }, timeoutMs);
    const code = /<errorCode>\s*(\d+)\s*<\/errorCode>/i.exec(res.body);
    return { ok: res.status >= 200 && res.status < 300, body: res.body, code: code ? Number(code[1]) : null };
  } catch { return { ok: false, body: '', code: null }; }
}

async function describeGateway(location: string, localAddress: string, allowLoopback: boolean, timeoutMs: number): Promise<Gateway | null> {
  let url: URL;
  try { url = new URL(location); } catch { return null; }
  // A router lives on the home network. Anything else in an SSDP answer is ignored.
  if (url.protocol !== 'http:' || !isHomeIPv4(url.hostname, allowLoopback)) return null;
  try {
    const res = await httpRequest(url, { method: 'GET' }, timeoutMs);
    if (res.status !== 200) return null;
    const base = /<URLBase>\s*(http:\/\/[^<\s]+)\s*<\/URLBase>/i.exec(res.body)?.[1];
    const root = base && isHomeIPv4(new URL(base).hostname, allowLoopback) ? base : location;
    for (const block of res.body.matchAll(/<service>([\s\S]*?)<\/service>/gi)) {
      const type = /<serviceType>\s*([^<\s]+)\s*<\/serviceType>/i.exec(block[1]!)?.[1];
      const ctl = /<controlURL>\s*([^<\s]+)\s*<\/controlURL>/i.exec(block[1]!)?.[1];
      if (!type || !ctl || !/^urn:schemas-upnp-org:service:WAN(?:IP|PPP)Connection:\d$/.test(type)) continue;
      const control = new URL(ctl, root);
      if (control.protocol !== 'http:' || !isHomeIPv4(control.hostname, allowLoopback)) continue;
      return { control, service: type, localAddress };
    }
  } catch { /* not a usable router */ }
  return null;
}

/** Ask a STUN server which public address this PC appears to have. */
export function stunPublicAddress(server: { host: string; port: number }, timeoutMs: number): Promise<string | null> {
  return new Promise(resolve => {
    const sock = dgram.createSocket('udp4');
    const txid = randomBytes(12);
    const req = Buffer.alloc(20); req.writeUInt16BE(0x0001, 0); req.writeUInt16BE(0, 2); req.writeUInt32BE(0x2112a442, 4); txid.copy(req, 8);
    let finished = false;
    const done = (value: string | null) => { if (finished) return; finished = true; clearTimeout(timer); try { sock.close(); } catch { /* closed */ } resolve(value); };
    const timer = setTimeout(() => done(null), timeoutMs);
    sock.on('error', () => done(null));
    sock.on('message', msg => {
      if (msg.length < 20 || msg.readUInt16BE(0) !== 0x0101 || msg.readUInt32BE(4) !== 0x2112a442 || !msg.subarray(8, 20).equals(txid)) return;
      let off = 20; const end = Math.min(msg.length, 20 + msg.readUInt16BE(2));
      while (off + 4 <= end) {
        const type = msg.readUInt16BE(off), len = msg.readUInt16BE(off + 2), v = off + 4;
        if (v + len > end) break;
        if ((type === 0x0020 || type === 0x0001) && len >= 8 && msg[v + 1] === 0x01) {
          const b = type === 0x0020 ? [msg[v + 4]! ^ 0x21, msg[v + 5]! ^ 0x12, msg[v + 6]! ^ 0xa4, msg[v + 7]! ^ 0x42] : [msg[v + 4]!, msg[v + 5]!, msg[v + 6]!, msg[v + 7]!];
          return done(b.join('.'));
        }
        off = v + len + ((4 - (len % 4)) % 4);
      }
    });
    sock.send(req, server.port, server.host, err => { if (err) done(null); });
  });
}

/**
 * Opens a direct route from outside to this PC without any server. It never touches anything but one
 * port mapping that it removes again on exit. The phone still has to prove who it is (pinned certificate + PIN).
 */
export class DirectAccess {
  private timer: ReturnType<typeof setInterval> | null = null;
  private stopped = true;
  private gateway: Gateway | null = null;
  private mappedPort: number | null = null;
  private running: Promise<void> | null = null;
  private current: DirectStatus = { state: 'idle', address: null, message: 'Not started.', publicIp: null };

  constructor(private readonly opts: DirectAccessOptions) {}

  status(): DirectStatus { return { ...this.current }; }
  private log(event: string, detail?: Record<string, unknown>) { this.opts.log?.(event, detail); }
  private step() { return this.opts.stepTimeoutMs ?? 3000; }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    void this.refresh();
    this.timer = setInterval(() => { void this.refresh(); }, REFRESH_MS);
    this.timer.unref?.();
  }

  /** Resolves when the current check has finished (or after waitMs). */
  async settled(waitMs: number): Promise<DirectStatus> {
    const run = this.running;
    if (run) await Promise.race([run, new Promise<void>(r => setTimeout(r, waitMs).unref?.())]);
    return this.status();
  }

  refresh(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    if (!this.running) this.running = this.check().catch(error => { this.log('direct_check_failed', { error: String(error instanceof Error ? error.message : error) }); }).finally(() => { this.running = null; });
    return this.running;
  }

  private set(state: DirectState, message: string, address: string | null = null, publicIp: string | null = null) {
    const changed = this.current.state !== state || this.current.address !== address;
    this.current = { state, address, message, publicIp };
    if (changed) this.log('direct_status', { state, address, publicIp });
  }

  private async findGateway(): Promise<Gateway | null> {
    const target = this.opts.ssdpAddress ?? '239.255.255.250', port = this.opts.ssdpPort ?? 1900, allowLoopback = this.opts.allowLoopback === true;
    for (const local of this.opts.lanAddresses().slice(0, 4)) {
      for (const location of await ssdpFind(local, target, port, this.step() + 500)) {
        const gw = await describeGateway(location, local, allowLoopback, this.step());
        if (gw) return gw;
      }
    }
    return null;
  }

  private async check(): Promise<void> {
    const local = this.opts.localPort();
    if (!local) { this.set('idle', 'Remote Play is not running yet.'); return; }
    if (this.current.state !== 'ready') this.set('checking', 'Checking whether your phone can reach this PC from outside…');

    const gw = this.gateway ?? await this.findGateway();
    if (!gw) {
      this.gateway = null;
      const ip = await this.stunIp();
      this.set(ip ? 'no_router_help' : 'no_internet',
        ip ? 'Your router did not answer the automatic port-opening request (UPnP). Switch "UPnP" on in the router settings, or open the port by hand.' : 'This PC does not seem to be online.', null, ip);
      return;
    }
    this.gateway = gw;

    const ext = await soap(gw, 'GetExternalIPAddress', {}, this.step());
    const routerIp = /<NewExternalIPAddress>\s*([\d.]+)\s*<\/NewExternalIPAddress>/i.exec(ext.body)?.[1] ?? null;
    if (!routerIp) { this.gateway = null; this.set('router_refused', 'The router answered, but would not tell its internet address.'); return; }
    const publicIp = await this.stunIp();
    // A router address that is private, or different from what the internet sees, means the provider shares one address between customers.
    if (!isPublicIPv4(routerIp) || (publicIp && publicIp !== routerIp)) {
      await this.unmap();
      this.set('shared_address', 'Your internet provider shares one public address between many customers, so nothing can reach this PC from outside directly. A direct connection is not possible on this connection.', null, publicIp ?? routerIp);
      return;
    }

    const external = await this.map(gw, local);
    if (external == null) { this.set('router_refused', 'The router refused to open the port. Open the FORGE port by hand in the router, or allow UPnP.', null, routerIp); return; }

    let host = routerIp;
    const dd = this.opts.duckdns;
    if (dd && /^[a-z0-9-]{1,63}$/i.test(dd.name) && /^[a-f0-9-]{16,64}$/i.test(dd.token)) {
      try {
        const res = await httpRequest(new URL(`https://www.duckdns.org/update?domains=${dd.name}&token=${dd.token}&ip=${routerIp}`), { method: 'GET' }, this.step() * 2);
        if (/^OK/i.test(res.body.trim())) host = `${dd.name.toLowerCase()}.duckdns.org`; else this.log('direct_duckdns_rejected');
      } catch { this.log('direct_duckdns_unreachable'); }
    }
    this.set('ready', `Ready. Your phone can reach this PC from outside at ${host}:${external}.`, `${host}:${external}`, routerIp);
  }

  private async stunIp(): Promise<string | null> {
    for (const server of this.opts.stunServers ?? DEFAULT_STUN) {
      const ip = await stunPublicAddress(server, this.step());
      if (ip) return ip;
    }
    return null;
  }

  /** Same outside port as inside when the router allows it; a router may insist on permanent entries (error 725). */
  private async map(gw: Gateway, internalPort: number): Promise<number | null> {
    const candidates = [this.mappedPort ?? internalPort, internalPort, 49000 + Math.floor(Math.random() * 1000), 49000 + Math.floor(Math.random() * 1000)];
    for (const external of [...new Set(candidates)]) {
      for (const lease of [LEASE_SECONDS, 0]) {
        const r = await soap(gw, 'AddPortMapping', {
          NewRemoteHost: '', NewExternalPort: external, NewProtocol: 'TCP', NewInternalPort: internalPort, NewInternalClient: gw.localAddress,
          NewEnabled: 1, NewPortMappingDescription: 'FORGE Remote Play', NewLeaseDuration: lease
        }, this.step());
        if (r.ok) { this.mappedPort = external; return external; }
        if (r.code !== 725) break; // only "permanent leases only" is worth retrying with lease 0
      }
    }
    return null;
  }

  private async unmap(): Promise<void> {
    const gw = this.gateway, port = this.mappedPort;
    this.mappedPort = null;
    if (gw && port) await soap(gw, 'DeletePortMapping', { NewRemoteHost: '', NewExternalPort: port, NewProtocol: 'TCP' }, 2000);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
    await this.unmap();
    this.current = { state: 'idle', address: null, message: 'Stopped.', publicIp: null };
  }
}
