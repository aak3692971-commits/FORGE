import { randomBytes } from 'node:crypto';
import { MAX_ENVELOPE_BYTES, isValidEnvelope } from '@forge/shared';
import { deviceIdFromPublicKey } from './security.js';
import { SignalingCore, type CoreReply, type Peer } from './signaling-core.js';
import { normalizeIceConfig, type IceConfig } from './ice.js';

/**
 * LAN signaling server.
 *
 * `SignalingHub` is transport-agnostic (it only needs objects with send/close), so every rule can be
 * tested without a network. `startSignalingServer` plugs the hub into a real wss:// server.
 *
 * Wire format: clients send FORGE envelopes. The server answers with small `{ type, payload }` JSON
 * messages: `hello`, `auth.ok`, `pair.opened`, `pair.request`, `pair.accept`, `pair.reject`,
 * `session.open` (to the host, fully signed), `session.accepted` (to the phone), relayed
 * `sdp.offer` / `sdp.answer` / `ice.candidate` / `session.close` / `session.state` / `telemetry.report`, and `error`.
 */
/** One game as advertised to a paired phone. The phone never receives file paths. */
export interface LibraryGameInfo {
  id: string; title: string; pinned?: boolean; isDlc?: boolean; hasCover?: boolean;
  coverUrl?: string; backdropUrl?: string; summary?: string; genres?: string[]; developer?: string; releaseYear?: number; rating?: number;
  ratings?: Array<{ source: string; kind?: string; score?: number; outOf?: number; count?: number; display?: string; label?: string }>;
}
export interface CoverPayload { mime: string; data: string }
/** Everything the phone's game page shows. No file paths. */
export interface GameDetailsInfo {
  id: string; title: string; description?: string; genres?: string[]; developers?: string[]; publishers?: string[];
  releaseDate?: string; requirements?: { minimum?: string; recommended?: string }; screenshotCount?: number;
  ratings?: Array<{ source: string; kind?: string; score?: number; outOf?: number; count?: number; display?: string; label?: string }>;
}
export interface HubSocket { send(data: string): void; close(code?: number, reason?: string): void }
export interface HubConnection { receive(raw: unknown): void; closed(): void; readonly deviceId: string | null }
export interface HubOptions {
  core?: SignalingCore;
  maxConnections?: number;
  authTimeoutMs?: number;
  maxMessagesPerWindow?: number;
  windowMs?: number;
  now?: () => number;
  /** Titles of verified games, shown read-only in the phone library after pairing. */
  libraryProvider?: () => LibraryGameInfo[];
  /** Small JPEG/PNG cover (base64) for one verified game, fetched on demand by the phone. */
  coverProvider?: (gameId: string) => Promise<CoverPayload | null>;
  /** Full details (description, requirements, ratings, screenshot count...) for one verified game, fetched when the phone opens its page. */
  detailsProvider?: (gameId: string) => Promise<GameDetailsInfo | null>;
  /** One screenshot (1-based) for one verified game, fetched on demand by the phone. */
  shotProvider?: (gameId: string, index: number) => Promise<CoverPayload | null>;
  /** STUN/TURN servers a paired phone may use when it is not on the same network as the PC. */
  iceProvider?: () => IceConfig;
  log?: (event: string, detail?: Record<string, unknown>) => void;
}

const RELAY_TYPES = new Set(['sdp.offer', 'sdp.answer', 'ice.candidate', 'session.close', 'session.state', 'telemetry.report']);
const ID = /^[a-f0-9]{32}$/;
const GAME_ID = /^game_[a-f0-9]{24}$/;
const REQUEST_ID = /^[A-Za-z0-9_-]{4,64}$/;
const MAX_SHOTS = 12;
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function cleanName(value: unknown, fallback: string): string {
  const text = typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 64) : '';
  return text || fallback;
}
function isRecord(v: unknown): v is Record<string, unknown> { return !!v && typeof v === 'object' && !Array.isArray(v); }

export class SignalingHub {
  readonly core: SignalingCore;
  private readonly sockets = new Map<string, HubSocket>();
  private readonly live = new Set<object>();
  private readonly opts: Required<Omit<HubOptions, 'core' | 'log' | 'libraryProvider' | 'coverProvider' | 'detailsProvider' | 'shotProvider' | 'iceProvider'>> & { log: NonNullable<HubOptions['log']> };

  private readonly libraryProvider: NonNullable<HubOptions['libraryProvider']>;
  private readonly coverProvider: NonNullable<HubOptions['coverProvider']>;
  private readonly detailsProvider: NonNullable<HubOptions['detailsProvider']>;
  private readonly shotProvider: NonNullable<HubOptions['shotProvider']>;
  private readonly iceProvider: NonNullable<HubOptions['iceProvider']>;

  constructor(options: HubOptions = {}) {
    this.libraryProvider = options.libraryProvider ?? (() => []);
    this.coverProvider = options.coverProvider ?? (async () => null);
    this.detailsProvider = options.detailsProvider ?? (async () => null);
    this.shotProvider = options.shotProvider ?? (async () => null);
    this.iceProvider = options.iceProvider ?? (() => ({ iceServers: [], iceTransportPolicy: 'all' }));
    this.core = options.core ?? new SignalingCore();
    this.opts = {
      maxConnections: options.maxConnections ?? 64,
      authTimeoutMs: options.authTimeoutMs ?? 10_000,
      maxMessagesPerWindow: options.maxMessagesPerWindow ?? 120,
      windowMs: options.windowMs ?? 10_000,
      now: options.now ?? Date.now,
      log: options.log ?? (() => {})
    };
  }

  connectedDeviceIds(): string[] { return [...this.sockets.keys()]; }

  /** Host revoked a phone: forget its permission and tell it. */
  /** Tells every connected phone that this PC has allowed to refresh its game list. Carries no game data. */
  notifyLibraryChanged(hostId: string): number {
    let sent = 0;
    for (const deviceId of this.sockets.keys()) {
      if (deviceId !== hostId && this.core.isAllowed(hostId, deviceId) && this.sendTo(deviceId, 'library.changed', { hostId })) sent++;
    }
    return sent;
  }

  /** True while at least one phone paired with this PC has an authenticated socket. */
  hasPairedReceiverOnline(hostId: string): boolean {
    return [...this.sockets.keys()].some(id => id !== hostId && this.core.isAllowed(hostId, id));
  }

  revoke(hostId: string, receiverId: string): void {
    this.core.revoke(hostId, receiverId);
    this.sendTo(receiverId, 'error', { code: 'revoked' });
  }

  connect(socket: HubSocket, source: string): HubConnection {
    if (this.live.size >= this.opts.maxConnections) {
      this.safeSend(socket, 'error', { code: 'server_busy' });
      try { socket.close(1013, 'busy'); } catch { /* already closed */ }
      return { receive() {}, closed() {}, deviceId: null };
    }
    const hub = this;
    const nonce = randomBytes(16).toString('base64url');
    const token = {};
    let deviceId: string | null = null;
    let role: 'host' | 'receiver' | null = null;
    let windowStart = this.opts.now(); let count = 0; let done = false;
    this.live.add(token);
    const timer = setTimeout(() => { if (!deviceId) { hub.safeSend(socket, 'error', { code: 'auth_timeout' }); try { socket.close(1008, 'auth timeout'); } catch { /* closed */ } } }, this.opts.authTimeoutMs);
    timer.unref?.();
    this.safeSend(socket, 'hello', { nonce });

    const reject = (code: string, close = false) => {
      hub.safeSend(socket, 'error', { code });
      if (close) { try { socket.close(1008, code); } catch { /* closed */ } }
    };

    const connection: HubConnection = {
      get deviceId() { return deviceId; },
      closed() {
        if (done) return; done = true; clearTimeout(timer); hub.live.delete(token);
        if (deviceId && hub.sockets.get(deviceId) === socket) { hub.sockets.delete(deviceId); hub.core.disconnect(deviceId); }
      },
      receive(raw: unknown) {
        if (done) return;
        const now = hub.opts.now();
        if (now - windowStart > hub.opts.windowMs) { windowStart = now; count = 0; }
        if (++count > hub.opts.maxMessagesPerWindow) return reject('rate_limited', true);
        if (typeof raw !== 'string' || raw.length > MAX_ENVELOPE_BYTES) return reject('bad_message', true);
        let message: unknown;
        try { message = JSON.parse(raw); } catch { return reject('bad_message', !deviceId); }
        if (!isValidEnvelope(message)) return reject('bad_message', !deviceId);
        const type = message.type as string;
        const payload = message.payload as Record<string, unknown>;

        if (!deviceId) {
          if (type !== 'auth') return reject('auth_required', true);
          const claimedRole = payload.role;
          const id = payload.deviceId; const publicKey = payload.publicKey; const signature = payload.signature;
          if ((claimedRole !== 'host' && claimedRole !== 'receiver') || typeof id !== 'string' || typeof publicKey !== 'string' || typeof signature !== 'string' || !ID.test(id)) return reject('auth_failed', true);
          let derived: string;
          try { derived = deviceIdFromPublicKey(publicKey); } catch { return reject('auth_failed', true); }
          if (derived !== id) return reject('auth_failed', true); // a device may only claim the ID derived from its own key
          const targetHostId = payload.targetHostId;
          let targetHost: Peer | null = null;
          if (targetHostId !== undefined) {
            if (claimedRole !== 'receiver' || typeof targetHostId !== 'string' || !ID.test(targetHostId)) return reject('auth_failed', true);
            targetHost = hub.core.getPeer(targetHostId);
            if (!targetHost || targetHost.role !== 'host') return reject('host_unavailable', true);
          }
          const peer: Peer = { role: claimedRole, deviceId: id, publicKey, name: cleanName(payload.name, claimedRole === 'host' ? 'FORGE host' : 'Receiver') };
          if (!hub.core.authenticate(peer, nonce, signature)) return reject('auth_failed', true);
          const previous = hub.sockets.get(id);
          if (previous && previous !== socket) { try { previous.close(4000, 'replaced'); } catch { /* closed */ } }
          deviceId = id; role = claimedRole; hub.sockets.set(id, socket);
          hub.opts.log('signaling_auth', { role, deviceId: id });
          const authReply: Record<string, unknown> = { deviceId: id, role: claimedRole, publicKey: peer.publicKey, name: peer.name };
          // The pinned TLS channel authenticates the host identity before the receiver stores its
          // Ed25519 public key. This preserves the existing handshake while enabling signed replies.
          if (targetHost) authReply.host = {
            deviceId: targetHost.deviceId,
            publicKey: targetHost.publicKey,
            name: targetHost.name,
            paired: hub.core.isAllowed(targetHost.deviceId, id)
          };
          if (targetHost && hub.core.isAllowed(targetHost.deviceId, id)) {
            try {
              (authReply.host as Record<string, unknown>).library = hub.mapLibrary();
            } catch { /* the library is optional; pairing must never fail because of it */ }
          }
          hub.safeSend(socket, 'auth.ok', authReply);
          return;
        }

        const me = deviceId;
        if (type === 'pair.open') {
          if (role !== 'host') return reject('forbidden');
          try { const { pin, expiresAt } = hub.core.openPairing(me); hub.sendTo(me, 'pair.opened', { pin, expiresAt }); } catch { reject('host_not_connected'); }
          return;
        }
        if (type === 'pair.request') {
          if (role !== 'receiver' || typeof payload.pin !== 'string') return reject('forbidden');
          const reply = hub.core.requestPair(me, payload.pin, source, hub.opts.now());
          if (reply) hub.deliver(reply); else reject('pair_failed');
          return;
        }
        if (type === 'pair.accept' || type === 'pair.reject') {
          if (role !== 'host' || typeof payload.deviceId !== 'string' || !ID.test(payload.deviceId)) return reject('forbidden');
          const reply = hub.core.approvePair(me, payload.deviceId, type === 'pair.accept');
          if (reply) hub.deliver(reply); else reject('pair_failed');
          return;
        }

        // Library, cover and launch requests. They run on the authenticated, pinned TLS socket and are only
        // honoured between a host and a receiver that already hold a pairing grant.
        if (type === 'library.get' || type === 'config.get' || type === 'cover.get' || type === 'game.details.get' || type === 'shot.get' || type === 'game.launch' || type === 'game.launch.result') {
          const peerId = payload.to;
          if (typeof peerId !== 'string' || !ID.test(peerId)) return reject('bad_message');
          if (type === 'game.launch.result') {
            const requestId = payload.requestId;
            if (role !== 'host' || !hub.core.isAllowed(me, peerId)) return reject('forbidden');
            if (typeof requestId !== 'string' || !REQUEST_ID.test(requestId)) return reject('bad_message');
            hub.sendTo(peerId, 'game.launch.result', { from: me, requestId, ok: payload.ok === true, ...(payload.ok === true ? {} : { error: cleanName(payload.error, 'launch_failed').slice(0, 120) }) });
            return;
          }
          if (role !== 'receiver' || !hub.core.isAllowed(peerId, me)) return reject('forbidden');
          if (type === 'library.get') { hub.safeSend(socket, 'library.list', { hostId: peerId, games: hub.mapLibrary() }); return; }
          if (type === 'config.get') { hub.safeSend(socket, 'host.config', { hostId: peerId, ...hub.mapIceConfig() }); return; }
          const gameId = payload.gameId;
          if (typeof gameId !== 'string' || !GAME_ID.test(gameId)) return reject('bad_message');
          if (type === 'cover.get') {
            hub.coverProvider(gameId)
              .then(cover => { if (cover) hub.safeSend(socket, 'cover.data', { gameId, mime: cover.mime, data: cover.data }); else hub.safeSend(socket, 'error', { code: 'cover_unavailable' }); })
              .catch(() => { hub.safeSend(socket, 'error', { code: 'cover_unavailable' }); });
            return;
          }
          if (type === 'game.details.get') {
            hub.detailsProvider(gameId)
              .then(details => { if (details) hub.safeSend(socket, 'game.details', { gameId, details: hub.mapDetails(details) }); else hub.safeSend(socket, 'error', { code: 'details_unavailable' }); })
              .catch(() => { hub.safeSend(socket, 'error', { code: 'details_unavailable' }); });
            return;
          }
          if (type === 'shot.get') {
            const index = payload.index;
            if (!Number.isSafeInteger(index) || (index as number) < 1 || (index as number) > MAX_SHOTS) return reject('bad_message');
            hub.shotProvider(gameId, index as number)
              .then(shot => { if (shot) hub.safeSend(socket, 'shot.data', { gameId, index, mime: shot.mime, data: shot.data }); else hub.safeSend(socket, 'error', { code: 'shot_unavailable' }); })
              .catch(() => { hub.safeSend(socket, 'error', { code: 'shot_unavailable' }); });
            return;
          }
          const requestId = payload.requestId;
          if (typeof requestId !== 'string' || !REQUEST_ID.test(requestId)) return reject('bad_message');
          if (!hub.sockets.has(peerId)) return reject('peer_offline');
          hub.sendTo(peerId, 'game.launch', { from: me, gameId, requestId });
          return;
        }

        const sessionId = payload.sessionId; const to = payload.to; const sequence = payload.sequence; const signature = payload.signature; const data = payload.data;
        if (typeof sessionId !== 'string' || typeof to !== 'string' || !ID.test(to) || !Number.isSafeInteger(sequence) || typeof signature !== 'string' || !isRecord(data)) return reject('bad_message');
        if (payload.from !== undefined && payload.from !== me) return reject('forbidden'); // never trust a claimed sender

        if (type === 'session.open') {
          if (role !== 'receiver') return reject('forbidden');
          const result = hub.core.openSession(me, to, sessionId, sequence as number, signature, data);
          if (!result) return reject('session_rejected');
          hub.sendTo(to, 'session.open', { sessionId, from: me, to, sequence, timestamp: hub.opts.now(), data, signature });
          hub.sendTo(me, 'session.accepted', { sessionId, hostId: to });
          return;
        }
        if (type === 'telemetry.report') {
          const jitter = data.jitterMs; const lost = data.packetsLost; const received = data.packetsReceived;
          if (role !== 'receiver' || typeof jitter !== 'number' || !Number.isFinite(jitter) || jitter < 0 || jitter > 60_000 ||
              typeof lost !== 'number' || !Number.isSafeInteger(lost) || lost < 0 || lost > 1_000_000_000 ||
              typeof received !== 'number' || !Number.isSafeInteger(received) || received < 0 || received > 1_000_000_000) return reject('bad_message');
        }
        if (RELAY_TYPES.has(type)) {
          if (!hub.sockets.has(to)) return reject('peer_offline');
          const reply = hub.core.relay(me, type, sessionId, to, sequence as number, signature, data);
          if (reply) hub.deliver(reply); else reject('relay_rejected');
          return;
        }
        reject('unsupported_type');
      }
    };
    return connection;
  }

  /** Network helper servers for a paired phone that is away from home. Re-validated; never throws. */
  mapIceConfig(): IceConfig {
    try { return normalizeIceConfig(this.iceProvider()); }
    catch { return { iceServers: [], iceTransportPolicy: 'all' }; }
  }

  /** Sanitised library for phones: bounded sizes, no paths, only well-typed fields. */
  mapLibrary(): Array<Record<string, unknown>> {
    try {
      return this.libraryProvider().slice(0, 200).map(g => ({
        id: String(g.id).slice(0, 64),
        title: cleanName(g.title, 'Game'),
        pinned: g.pinned === true,
        ...(g.isDlc === true ? { isDlc: true } : {}),
        ...(g.hasCover === true ? { hasCover: true } : {}),
        ...(typeof g.coverUrl === 'string' && /^https:\/\//i.test(g.coverUrl) ? { coverUrl: g.coverUrl.slice(0, 512) } : {}),
        ...(typeof g.backdropUrl === 'string' && /^https:\/\//i.test(g.backdropUrl) ? { backdropUrl: g.backdropUrl.slice(0, 512) } : {}),
        ...(typeof g.summary === 'string' ? { summary: g.summary.slice(0, 4000) } : {}),
        ...(Array.isArray(g.genres) ? { genres: g.genres.slice(0, 6).map(x => String(x).slice(0, 40)) } : {}),
        ...(typeof g.developer === 'string' ? { developer: g.developer.slice(0, 100) } : {}),
        ...(finite(g.releaseYear) ? { releaseYear: Math.trunc(g.releaseYear) } : {}),
        ...(finite(g.rating) ? { rating: g.rating } : {}),
        ...(Array.isArray(g.ratings) ? { ratings: g.ratings.slice(0, 8).map(r => ({
          source: cleanName(r.source, 'Rating').slice(0, 40),
          ...(typeof r.kind === 'string' ? { kind: r.kind.slice(0, 16) } : {}),
          ...(finite(r.score) ? { score: r.score } : {}),
          ...(finite(r.outOf) ? { outOf: r.outOf } : {}),
          ...(finite(r.count) ? { count: Math.trunc(r.count) } : {}),
          ...(typeof r.display === 'string' ? { display: r.display.slice(0, 40) } : {}),
          ...(typeof r.label === 'string' ? { label: r.label.slice(0, 40) } : {})
        })) } : {})
      }));
    } catch { return []; /* the library is optional; pairing must never fail because of it */ }
  }

  /** Sanitised details for the phone's game page: bounded sizes, plain text only, no paths. */
  mapDetails(d: GameDetailsInfo): Record<string, unknown> {
    const text = (v: unknown, max: number): string | undefined => typeof v === 'string' && v.trim() ? v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').slice(0, max) : undefined;
    const list = (v: unknown, count: number, max: number): string[] | undefined => Array.isArray(v) ? v.slice(0, count).map(x => text(x, max)).filter((x): x is string => !!x) : undefined;
    const req = d.requirements ?? {};
    const minimum = text(req.minimum, 4000); const recommended = text(req.recommended, 4000);
    const out: Record<string, unknown> = {
      id: String(d.id).slice(0, 64),
      title: cleanName(d.title, 'Game'),
      ...(text(d.description, 12000) ? { description: text(d.description, 12000) } : {}),
      ...(list(d.genres, 8, 40)?.length ? { genres: list(d.genres, 8, 40) } : {}),
      ...(list(d.developers, 4, 100)?.length ? { developers: list(d.developers, 4, 100) } : {}),
      ...(list(d.publishers, 4, 100)?.length ? { publishers: list(d.publishers, 4, 100) } : {}),
      ...(text(d.releaseDate, 32) ? { releaseDate: text(d.releaseDate, 32) } : {}),
      ...(minimum || recommended ? { requirements: { ...(minimum ? { minimum } : {}), ...(recommended ? { recommended } : {}) } } : {}),
      ...(finite(d.screenshotCount) ? { screenshotCount: Math.max(0, Math.min(MAX_SHOTS, Math.trunc(d.screenshotCount))) } : {}),
      ...(Array.isArray(d.ratings) ? { ratings: d.ratings.slice(0, 8).map(r => ({
        source: cleanName(r.source, 'Rating').slice(0, 40),
        ...(typeof r.kind === 'string' ? { kind: r.kind.slice(0, 16) } : {}),
        ...(finite(r.score) ? { score: r.score } : {}),
        ...(finite(r.outOf) ? { outOf: r.outOf } : {}),
        ...(finite(r.count) ? { count: Math.trunc(r.count) } : {}),
        ...(typeof r.display === 'string' ? { display: r.display.slice(0, 40) } : {}),
        ...(typeof r.label === 'string' ? { label: r.label.slice(0, 40) } : {})
      })) } : {})
    };
    return out;
  }

  private deliver(reply: CoreReply): void { this.sendTo(reply.to, reply.type, reply.payload); }
  private sendTo(deviceId: string, type: string, payload: Record<string, unknown>): boolean {
    const socket = this.sockets.get(deviceId);
    return socket ? this.safeSend(socket, type, payload) : false;
  }
  private safeSend(socket: HubSocket, type: string, payload: Record<string, unknown>): boolean {
    try { socket.send(JSON.stringify({ type, payload })); return true; } catch { return false; }
  }
}

/* ---- real network transport (wss) ---- */

interface WsLike { send(data: string): void; close(code?: number, reason?: string): void; on(event: string, listener: (...args: any[]) => void): void }
interface WsServerLike { clients?: Set<{ terminate(): void }>; on(event: string, listener: (...args: any[]) => void): void; close(callback?: () => void): void }
interface WsModule { WebSocketServer: new (options: { server: unknown; maxPayload: number }) => WsServerLike }

export interface SignalingServerOptions {
  port: number;
  host?: string;
  tls: { key: string; cert: string };
  hub?: SignalingHub;
  maxPayload?: number;
}
export interface RunningSignalingServer { hub: SignalingHub; port: number; close(): Promise<void> }

export async function startSignalingServer(options: SignalingServerOptions): Promise<RunningSignalingServer> {
  const moduleName = 'ws';
  const { WebSocketServer } = (await import(moduleName)) as WsModule;
  const https = await import('node:https');
  const hub = options.hub ?? new SignalingHub();
  const server = https.createServer({ key: options.tls.key, cert: options.tls.cert, minVersion: 'TLSv1.2' }, (_req, res) => { res.writeHead(404); res.end(); });
  const wss = new WebSocketServer({ server, maxPayload: options.maxPayload ?? MAX_ENVELOPE_BYTES });
  wss.on('connection', (ws: WsLike, request: { socket?: { remoteAddress?: string } }) => {
    const connection = hub.connect({ send: d => ws.send(d), close: (c, r) => ws.close(c, r) }, request.socket?.remoteAddress ?? 'unknown');
    ws.on('message', (data: unknown) => connection.receive(typeof data === 'string' ? data : Buffer.isBuffer(data) ? data.toString('utf8') : String(data)));
    ws.on('close', () => connection.closed());
    ws.on('error', () => connection.closed());
  });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(options.port, options.host ?? '0.0.0.0', () => resolve()); });
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : options.port;
  return {
    hub, port,
    close: () => new Promise<void>(resolve => {
      // ws only reports 'close' after every client has gone, so end the clients first.
      for (const client of wss.clients ?? []) { try { client.terminate(); } catch { /* already closed */ } }
      wss.close(() => { server.close(() => resolve()); server.closeAllConnections?.(); });
    })
  };
}
