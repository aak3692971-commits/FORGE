import os from 'node:os';
import path from 'node:path';
import type { SessionState } from '@forge/shared';
import type { DeviceIdentity } from './security.js';
import type { SecureMessage } from './session-security.js';
import { loadOrCreateTlsMaterial, type TlsMaterial } from './self-signed-cert.js';
import { SignalingClient, type SignalingTransport } from './signaling-client.js';
import type { IceConfig } from './ice.js';
import { SignalingHub, startSignalingServer, type CoverPayload, type GameDetailsInfo, type LibraryGameInfo, type RunningSignalingServer } from './signaling-server.js';
import type { PairingStore } from './pairing.js';
import { startDiscoveryResponder, type DiscoveryResponder } from './lan-discovery.js';

export const DEFAULT_SIGNALING_PORT = 48600;

export interface PairingInfo {
  pin: string;
  expiresAt: number;
  hostDeviceId: string;
  port: number;
  addresses: string[];
  fingerprint256: string;
  uri: string;
}
export interface NetworkStatus {
  running: boolean;
  port: number | null;
  hostDeviceId: string;
  hostConnected: boolean;
  addresses: string[];
  fingerprint256: string | null;
  pairingOpen: boolean;
  pairingExpiresAt: number | null;
  error: string | null;
}
type PairingPinWaiter = {
  resolve: (value: { pin: string; expiresAt: number }) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

export interface NetworkServiceOptions {
  userDataDir: string;
  identity: DeviceIdentity;
  port?: number;
  log?: (level: 'INFO' | 'WARN' | 'ERROR', message: string, detail?: Record<string, unknown>) => void;
  /** Called after a phone is approved and stored. */
  onDevicePaired?: (device: { deviceId: string; name: string }) => void;
  /** Return false to refuse a pairing request that presented a valid PIN. Default: accept. */
  approvePairing?: (device: { deviceId: string; name: string }) => Promise<boolean> | boolean;
  libraryProvider?: () => LibraryGameInfo[];
  coverProvider?: (gameId: string) => Promise<CoverPayload | null>;
  detailsProvider?: (gameId: string) => Promise<GameDetailsInfo | null>;
  shotProvider?: (gameId: string, index: number) => Promise<CoverPayload | null>;
  /** Helper servers (STUN/TURN) handed to a paired phone that is away from home. */
  iceProvider?: () => IceConfig;
  /** Optional name or IP[:port] that reaches this PC from outside the home network; added to the pairing link. */
  awayAddress?: () => string | null;
  /** A paired phone asked to start a verified game (by ID, never by path). */
  onGameLaunch?: (peerId: string, gameId: string) => Promise<{ ok: boolean; error?: string }>;
  /** Pairing-code lifetime in ms, read each time a PIN is opened so the 2/5/10 minute setting takes effect immediately. */
  pinTtlMs?: () => number | Promise<number>;
  onSessionOpen?: (peerId: string, sessionId: string) => void;
  /** Verified SDP answers, ICE candidates and session.close from the receiver. */
  onSignal?: (message: SecureMessage) => void;
  onSessionState?: (state: SessionState, peerId: string, sessionId: string) => void;
  /** Injection points for tests. */
  interfaces?: () => NodeJS.Dict<os.NetworkInterfaceInfo[]>;
  loadWs?: () => Promise<{ new (url: string, options?: unknown): SignalingTransport }>;
}

/** IPv4 addresses of this PC on the local network (what a phone on the same Wi-Fi can reach). */
export function lanAddresses(read: () => NodeJS.Dict<os.NetworkInterfaceInfo[]> = os.networkInterfaces): string[] {
  const out: string[] = [];
  for (const list of Object.values(read())) {
    for (const item of list ?? []) {
      if (item.family === 'IPv4' && !item.internal && !item.address.startsWith('169.254.') && !out.includes(item.address)) out.push(item.address);
    }
  }
  return out;
}

/** Text a phone can scan or paste: address list, port, certificate fingerprint to pin, and the one-time PIN. */
export function buildPairingUri(info: { addresses: string[]; port: number; fingerprint256: string; pin: string; hostDeviceId: string; awayAddress?: string | null }): string {
  const params = new URLSearchParams({
    host: info.addresses.join(','),
    port: String(info.port),
    fp: info.fingerprint256.replace(/:/g, '').toLowerCase(),
    pin: info.pin,
    id: info.hostDeviceId
  });
  // Optional address the phone can use when it is not at home (a name or IP that reaches this PC from outside).
  if (info.awayAddress) params.set('away', info.awayAddress);
  return `forge://pair?${params.toString()}`;
}

/** Direct in-process transport for the host's own SignalingClient so loopback TLS/firewall/proxy issues can never break pairing. */
function createLocalHubTransport(hub: SignalingHub): SignalingTransport {
  let state = 1; // OPEN
  const transport: SignalingTransport = {
    get readyState() { return state; },
    onopen: null,
    onmessage: null,
    onclose: null,
    onerror: null,
    send(data: string) {
      if (state !== 1) return;
      queueMicrotask(() => { if (state === 1) connection.receive(data); });
    },
    close() {
      if (state === 3) return;
      state = 3;
      connection.closed();
      queueMicrotask(() => transport.onclose?.({ code: 1000, reason: "closed" }));
    }
  };
  const connection = hub.connect({
    send(data: string) {
      if (state !== 1) return;
      queueMicrotask(() => { if (state === 1) transport.onmessage?.({ data }); });
    },
    close(code?: number, reason?: string) {
      if (state === 3) return;
      state = 3;
      queueMicrotask(() => transport.onclose?.({ code: code ?? 1000, reason: reason ?? "" }));
    }
  }, "127.0.0.1");
  queueMicrotask(() => { if (state === 1) transport.onopen?.(); });
  return transport;
}

export class NetworkService {
  private server: RunningSignalingServer | null = null;
  private client: SignalingClient | null = null;
  private tls: TlsMaterial | null = null;
  private starting: Promise<void> | null = null;
  private hostConnected = false;
  private pairing: { pin: string; expiresAt: number } | null = null;
  private pinWaiters: PairingPinWaiter[] = [];
  private lastError: string | null = null;
  private pairingDirStore: PairingStore | null = null;
  private discovery: DiscoveryResponder | null = null;

  constructor(private readonly opts: NetworkServiceOptions) {}

  get running() { return this.server !== null; }
  get pairingStore(): PairingStore | null { return this.pairingDirStore; }

  /** The paired-device store, usable before the server starts. */
  async store(): Promise<PairingStore> {
    if (!this.pairingDirStore) {
      const { PairingStore: Store } = await import('./pairing.js');
      this.pairingDirStore = new Store(path.join(this.opts.userDataDir, 'pairing'));
    }
    await this.pairingDirStore.init();
    return this.pairingDirStore;
  }

  /** Start once, on demand. The LAN port stays closed until pairing is opened or a device is already paired. */
  start(): Promise<void> {
    // `starting` stays set after a successful start, so a second caller that arrives while the first start is
    // still in progress waits for it instead of seeing a half-built service (server open, client not ready yet).
    if (!this.starting) {
      this.starting = this.doStart().catch(async error => {
        // A failed start must not leave a listening server with no client behind: release everything so a retry is clean.
        await this.abortStart();
        this.starting = null;
        this.lastError = String(error instanceof Error ? error.message : error);
        throw error;
      });
    }
    return this.starting;
  }

  private async abortStart(): Promise<void> {
    try { this.client?.stop(); } catch { /* already stopped */ }
    this.client = null;
    const server = this.server; this.server = null;
    const discovery = this.discovery; this.discovery = null;
    if (discovery) { try { await discovery.close(); } catch { /* already closed */ } }
    this.hostConnected = false; this.pairing = null;
    if (server) { try { await server.close(); } catch { /* port already released */ } }
  }

  private async doStart(): Promise<void> {
    const log = this.opts.log ?? (() => {});
    const addresses = lanAddresses(this.opts.interfaces);
    this.lastError = null;
    this.tls = await loadOrCreateTlsMaterial(path.join(this.opts.userDataDir, 'tls'), addresses);
    // Permissions live in memory inside the signaling core; restore the ones paired in earlier runs so a phone can reconnect after a restart.
    const pairedStore = await this.store();
    const hub = new SignalingHub({ libraryProvider: this.opts.libraryProvider, coverProvider: this.opts.coverProvider, detailsProvider: this.opts.detailsProvider, shotProvider: this.opts.shotProvider, iceProvider: this.opts.iceProvider });
    for (const device of pairedStore.list()) hub.core.allowReceiver(this.opts.identity.deviceId, device.deviceId);
    const requestedPort = this.opts.port ?? DEFAULT_SIGNALING_PORT;
    try {
      this.server = await startSignalingServer({ port: requestedPort, host: '0.0.0.0', tls: this.tls, hub });
    } catch (error) {
      const code = error && typeof error === 'object' && 'code' in error ? String((error as {code?: unknown}).code) : '';
      if (code !== 'EADDRINUSE' || requestedPort === 0) throw error;
      log('WARN', 'Preferred pairing port is already in use; selecting an available local port', { requestedPort });
      this.server = await startSignalingServer({ port: 0, host: '0.0.0.0', tls: this.tls, hub });
    }
    const runningServer = this.server;
    this.discovery = await startDiscoveryResponder({ hostDeviceId: this.opts.identity.deviceId, getSignalingPort: () => runningServer?.port ?? null, getFingerprint: () => this.tls?.fingerprint256 ?? null, log });
    const store = await this.store();
    const cert = this.tls.cert;
    const WsClass = this.opts.loadWs ? await this.opts.loadWs() : null;
    const transportFactory = WsClass
      ? (url: string) => new WsClass(url, { ca: cert, rejectUnauthorized: true })
      : () => createLocalHubTransport(hub);
    const client = new SignalingClient(this.opts.identity, path.join(this.opts.userDataDir, 'pairing'), `wss://127.0.0.1:${this.server.port}`, transportFactory, {
      onStatus: status => {
        this.hostConnected = status === 'connected';
        if (status === 'connected') this.lastError = null;
        if (status === 'disconnected') {
          const error = new Error('The authenticated signaling connection was closed.');
          for (const waiter of this.pinWaiters.splice(0)) { clearTimeout(waiter.timer); waiter.reject(error); }
        }
      },
      onError: code => {
        this.lastError = `Signaling server error: ${String(code).slice(0, 80)}`;
        log('ERROR', 'Signaling server rejected a host request', { code: String(code).slice(0, 80) });
        for (const waiter of this.pinWaiters.splice(0)) { clearTimeout(waiter.timer); waiter.reject(new Error(this.lastError)); }
      },
      onPairingPin: (pin, expiresAt) => {
        this.pairing = { pin, expiresAt };
        for (const waiter of this.pinWaiters.splice(0)) { clearTimeout(waiter.timer); waiter.resolve({ pin, expiresAt }); }
        log('INFO', 'Pairing PIN opened', { expiresAt });
      },
      onPairRequest: async device => {
        const allowed = this.opts.approvePairing ? await this.opts.approvePairing({ deviceId: device.deviceId, name: device.name }) : true;
        if (allowed) { this.pairing = null; this.opts.onDevicePaired?.({ deviceId: device.deviceId, name: device.name }); }
        log(allowed ? 'INFO' : 'WARN', allowed ? 'Device paired' : 'Pairing refused', { deviceId: device.deviceId });
        return allowed;
      },
      onGameLaunch: (peerId, gameId) => this.opts.onGameLaunch ? this.opts.onGameLaunch(peerId, gameId) : Promise.resolve({ ok: false, error: 'not_supported' }),
      onSessionOpen: (peerId, sessionId) => { this.opts.onSessionOpen?.(peerId, sessionId); log('INFO', 'Receiver opened a session', { peerId }); },
      onSignal: message => this.opts.onSignal?.(message),
      onSessionState: (state, peerId, sessionId) => this.opts.onSessionState?.(state, peerId, sessionId)
    }, store); // one paired-device store shared by the service and the signaling client
    this.client = client;
    await client.start();
    log('INFO', 'Signaling server started', { port: this.server.port, addresses: addresses.length });
  }

  /** Generate a one-time PIN. Starts the server first if needed. */
  async openPairing(timeoutMs = 20_000): Promise<PairingInfo> {
    await this.start();
    const client = this.client; const server = this.server; const tls = this.tls;
    if (!client || !server || !tls) throw new Error('Remote Play did not finish starting. Close and reopen FORGE, then retry pairing.');

    const authWaitMs = Math.max(5_000, Math.min(45_000, timeoutMs));
    const startedAt = Date.now();
    const deadline = startedAt + authWaitMs;
    let observedError = this.lastError;
    let observedErrorAt: number | null = observedError ? startedAt : null;
    while (!client.isAuthenticated || !this.hostConnected) {
      if (this.lastError !== observedError) {
        observedError = this.lastError;
        observedErrorAt = observedError ? Date.now() : null;
      }
      // Allow the client's first automatic reconnect to run, then fail promptly
      // with the real TLS/socket/auth error instead of waiting out the full IPC timeout.
      if (observedError && observedErrorAt !== null && Date.now() - observedErrorAt >= 5_000) {
        throw new Error(`FORGE could not authenticate its local pairing connection: ${observedError}. Check Windows Firewall and the FORGE local certificate, then retry.`);
      }
      if (Date.now() >= deadline) {
        const detail = this.lastError ? ` Last signaling detail: ${this.lastError}.` : '';
        throw new Error(`FORGE could not authenticate its local pairing connection within ${Math.round(authWaitMs / 1000)} seconds.${detail} Check Windows Firewall and restart FORGE.`);
      }
      await new Promise(resolve => setTimeout(resolve, 50));
    }

    const pinWaitMs = 8_000;
    const waiterRef: { current: PairingPinWaiter | null } = { current: null };
    const waited = new Promise<{ pin: string; expiresAt: number }>((resolve, reject) => {
      const waiter: PairingPinWaiter = {
        resolve,
        reject,
        timer: setTimeout(() => {
          this.pinWaiters = this.pinWaiters.filter(item => item !== waiter);
          reject(new Error(this.lastError || 'The local signaling server authenticated, but did not return a pairing code. Restart Remote Play and try again.'));
        }, pinWaitMs)
      };
      waiterRef.current = waiter;
      this.pinWaiters.push(waiter);
      waiter.timer.unref?.();
    });
    try {
      const ttl = await this.opts.pinTtlMs?.();
      if (typeof ttl === 'number') server.hub.core.setPinTtlMs(ttl);
    } catch { /* keep the previous lifetime */ }
    try { client.openPairing(); }
    catch (error) {
      const activeWaiter = waiterRef.current;
      if (activeWaiter) {
        const index = this.pinWaiters.indexOf(activeWaiter);
        if (index >= 0) this.pinWaiters.splice(index, 1);
        clearTimeout(activeWaiter.timer);
      }
      throw error instanceof Error ? error : new Error(String(error));
    }
    const { pin, expiresAt } = await waited;
    const addresses = lanAddresses(this.opts.interfaces);
    const info = { pin, expiresAt, hostDeviceId: this.opts.identity.deviceId, port: server.port, addresses, fingerprint256: tls.fingerprint256, awayAddress: this.opts.awayAddress?.() ?? null };
    return { ...info, uri: buildPairingUri(info) };
  }

  status(now = Date.now()): NetworkStatus {
    const open = this.pairing && this.pairing.expiresAt > now ? this.pairing : null;
    return {
      running: this.running, port: this.server?.port ?? null, hostDeviceId: this.opts.identity.deviceId, hostConnected: this.hostConnected,
      addresses: lanAddresses(this.opts.interfaces), fingerprint256: this.tls?.fingerprint256 ?? null,
      pairingOpen: Boolean(open), pairingExpiresAt: open?.expiresAt ?? null, error: this.lastError
    };
  }

  phoneOnline(): boolean {
    return this.server?.hub.hasPairedReceiverOnline(this.opts.identity.deviceId) ?? false;
  }

  async listDevices() {
    const store = await this.store();
    return store.list().map(d => ({ deviceId: d.deviceId, name: d.name, pairedAt: d.pairedAt, lastSeenAt: d.lastSeenAt }));
  }

  async revokeDevice(deviceId: string): Promise<boolean> {
    const store = await this.store();
    const removed = await store.revoke(deviceId);
    this.server?.hub.revoke(this.opts.identity.deviceId, deviceId);
    return removed;
  }

  /** Push "library changed" to paired phones that are online. Returns how many were told. */
  notifyLibraryChanged(): number {
    return this.server?.hub.notifyLibraryChanged(this.opts.identity.deviceId) ?? 0;
  }

  /** The hub for the host's own session handling (WebRTC wiring in a later step). */
  get signaling(): SignalingClient | null { return this.client; }

  async stop(): Promise<void> {
    this.pairing = null; this.hostConnected = false;
    try { this.client?.stop(); } catch { /* already stopped */ }
    this.client = null;
    const server = this.server; this.server = null; this.starting = null;
    const discovery = this.discovery; this.discovery = null;
    if (discovery) { try { await discovery.close(); } catch { /* already closed */ } }
    if (server) await server.close();
  }
}
