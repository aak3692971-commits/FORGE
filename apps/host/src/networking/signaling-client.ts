import { createEnvelope, encodeEnvelope, type MessageType, type SessionState } from '@forge/shared';
import { randomBytes } from 'node:crypto';
import { authBytes, loadOrCreateIdentity, sessionSignatureBytes, type DeviceIdentity } from './security.js';
import { PairingStore } from './pairing.js';
import { SessionSecurity, type SecureMessage } from './session-security.js';

export interface SignalingTransport { send(data: string): void; close(): void; readonly readyState: number; onopen: (() => void) | null; onmessage: ((event: { data: unknown }) => void) | null; onclose: ((event?: unknown) => void) | null; onerror: ((event?: unknown) => void) | null }
export interface SignalingHooks { onStatus?(status: 'connecting' | 'connected' | 'disconnected'): void; onError?(code: string): void; onPairingPin?(pin: string, expiresAt: number): void; onPairRequest?(device: { deviceId: string; publicKey: string; name: string }): Promise<boolean>; onGameLaunch?(peerId: string, gameId: string): Promise<{ ok: boolean; error?: string }>; onSessionOpen?(peerId: string, sessionId: string): void; onSignal?(message: SecureMessage): void; onSessionState?(state: SessionState, peerId: string, sessionId: string): void; }
const URL_RE = /^wss:\/\/[^\s]{1,512}$/i;

export class SignalingClient {
  readonly identity: DeviceIdentity;
  readonly pairing: PairingStore;
  private socket: SignalingTransport | null = null;
  private sequence = 0;
  private serverNonce = '';
  private authenticated = false;
  private authPending = false;
  private readonly controlSessionId = 'control_0001';
  private stopped = true;
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  private attempts = 0;
  private sessions = new Map<string, SessionSecurity>();
  constructor(identity: DeviceIdentity, pairingDir: string, private url: string, private readonly transportFactory: (url: string) => SignalingTransport, private readonly hooks: SignalingHooks = {}, sharedPairingStore?: PairingStore) { this.identity = identity; this.pairing = sharedPairingStore ?? new PairingStore(pairingDir); }
  setUrl(url: string) { if (!URL_RE.test(url)) throw new Error('Invalid signaling URL'); this.url = url; }
  async start() { await this.pairing.init(); this.stopped = false; this.connect(); }
  stop() { this.stopped = true; this.authenticated = false; this.authPending = false; if (this.reconnectTimer) clearTimeout(this.reconnectTimer); this.reconnectTimer = undefined; try { this.socket?.close(); } catch {} this.socket = null; this.hooks.onStatus?.('disconnected'); }
  get isAuthenticated() { return this.authenticated; }
  openPairing() { if (!this.authenticated) throw new Error('The host has not authenticated with its local signaling server yet.'); if (!this.sendRaw({ type: 'pair.open', payload: {} })) throw new Error('Could not send the pairing request to the signaling server.'); }
  createSession(peerId: string, now = Date.now()) {
    if (!/^[a-f0-9]{32}$/.test(peerId)) throw new Error('Invalid peer ID');
    if (!this.socket || this.socket.readyState !== 1) throw new Error('Signaling transport is not connected');
    const sessionId = `sess_${cryptoRandomId()}`;
    const security = new SessionSecurity(sessionId, this.identity.deviceId, peerId, 1);
    this.sessions.set(sessionId, security);
    security.transition('negotiating');
    if (!this.sendSigned('session.open', sessionId, peerId, { requestedAt: now })) {
      this.sessions.delete(sessionId);
      throw new Error('Failed to send session.open');
    }
    return sessionId;
  }
  sendSession(type: Extract<MessageType, 'sdp.offer'|'sdp.answer'|'ice.candidate'|'session.close'|'telemetry.report'>, sessionId: string, peerId: string, payload: Record<string, unknown>) { const s = this.sessions.get(sessionId); if (!s || s.lifecycle === 'closed') throw new Error('Unknown or closed session'); this.sendSigned(type, sessionId, peerId, payload); }
  markSession(sessionId: string, state: SessionState) { const s = this.sessions.get(sessionId); if (!s) return false; s.transition(state); return true; }
  closeSession(sessionId: string) { const s = this.sessions.get(sessionId); if (!s) return; if (s.lifecycle !== 'closed') { if (s.lifecycle === 'connected') s.transition('disconnected'); if (s.lifecycle === 'disconnected' || s.lifecycle === 'negotiating' || s.lifecycle === 'created') s.transition('closed'); } this.sessions.delete(sessionId); }
  private connect() {
    if (this.stopped) return;
    this.authenticated = false; this.authPending = false; this.serverNonce = '';
    this.hooks.onStatus?.('connecting');
    let ws: SignalingTransport;
    try { ws = this.transportFactory(this.url); }
    catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      this.hooks.onError?.(`transport_create_failed:${detail.slice(0, 120)}`);
      this.retry(); return;
    }
    this.socket = ws;
    ws.onopen = () => { /* A TCP/WebSocket open is not an authenticated host connection. Wait for auth.ok. */ };
    ws.onmessage = e => { try { const m = JSON.parse(String(e.data)); if (m && typeof m === 'object') void this.handle(m); } catch { this.hooks.onError?.('invalid_signaling_response'); } };
    ws.onclose = event => {
      const wasAuthenticated = this.authenticated;
      if (this.socket === ws) this.socket = null;
      this.authenticated = false; this.authPending = false;
      if (!this.stopped && !wasAuthenticated) {
        const info = event && typeof event === 'object' ? event as { code?: unknown; reason?: unknown } : {};
        const code = typeof info.code === 'number' ? info.code : 0;
        const reason = typeof info.reason === 'string' ? info.reason.slice(0, 80) : '';
        this.hooks.onError?.(`signaling_socket_closed:${code}${reason ? `:${reason}` : ''}`);
      }
      this.hooks.onStatus?.('disconnected');
      this.retry();
    };
    ws.onerror = event => {
      if (this.stopped || this.socket !== ws) return;
      const detail = event && typeof event === 'object' && 'message' in event && typeof (event as {message?: unknown}).message === 'string'
        ? String((event as {message: string}).message).slice(0, 100) : 'WebSocket transport error';
      this.hooks.onError?.(`signaling_transport_error:${detail}`);
    };
  }
  private retry() { if (this.stopped) return; const delay = Math.min(30_000, 1000 * 2 ** Math.min(this.attempts++, 5)); this.reconnectTimer = setTimeout(() => this.connect(), delay); }
  private sendRaw(message: { type: string; payload: Record<string, unknown> }) { if (!this.socket || this.socket.readyState !== 1) return false; try { const env = createEnvelope(message.type as MessageType, this.controlSessionId, ++this.sequence, message.payload); this.socket.send(encodeEnvelope(env)); return true; } catch { return false; } }
  private sendSigned(type: MessageType, sessionId: string, peerId: string, payload: Record<string, unknown>) { const sequence = ++this.sequence; const signature = this.identity.sign(sessionSignatureBytes({ type, from: this.identity.deviceId, to: peerId, sessionId, sequence, payload, protocolVersion: 1 })); return this.sendRaw({ type, payload: { sessionId, peerId, sequence, timestamp: Date.now(), from: this.identity.deviceId, to: peerId, data: payload, signature } }); }
  private async handle(m: any) {
    if (m.type === 'error' && typeof m.payload?.code === 'string') { if (!this.authenticated) this.authPending = false; this.hooks.onError?.(m.payload.code); return; }
    if (m.type === 'auth.ok') {
      if (!this.authPending || !this.serverNonce || m.payload?.deviceId !== this.identity.deviceId || m.payload?.role !== 'host') { this.authenticated = false; this.authPending = false; this.hooks.onError?.('host_auth_reply_mismatch'); return; }
      this.authPending = false; this.authenticated = true; this.attempts = 0; this.hooks.onStatus?.('connected'); return;
    }
    if (m.type === 'hello' && typeof m.payload?.nonce === 'string') { this.serverNonce = m.payload.nonce; this.authPending = false; this.authenticated = false; const sent = this.sendRaw({ type: 'auth', payload: { role: 'host', deviceId: this.identity.deviceId, publicKey: this.identity.publicKey, signature: this.identity.sign(authBytes('host', this.identity.deviceId, this.serverNonce, 1)) } }); this.authPending = sent; if (!sent) this.hooks.onError?.('host_auth_send_failed'); return; }
    if (m.type === 'pair.opened' && typeof m.payload?.pin === 'string') { const pin = String(m.payload.pin); if (/^\d{6}$/.test(pin)) this.hooks.onPairingPin?.(pin, Number(m.payload.expiresAt)); return; }
    if (m.type === 'pair.request') { const p = m.payload; if (typeof p?.deviceId !== 'string' || typeof p.publicKey !== 'string' || typeof p.name !== 'string') return; const approved = Boolean(await this.hooks.onPairRequest?.({ deviceId: p.deviceId, publicKey: p.publicKey, name: p.name })); if (approved) await this.pairing.authorize({ deviceId: p.deviceId, publicKey: p.publicKey, name: p.name.slice(0,64), pairedAt: Date.now(), lastSeenAt: null }); this.sendRaw({ type: approved ? 'pair.accept' : 'pair.reject', payload: { deviceId: p.deviceId } }); return; }
    if (m.type === 'game.launch') {
      const p = m.payload;
      if (typeof p?.from !== 'string' || typeof p.gameId !== 'string' || typeof p.requestId !== 'string') return;
      if (!this.pairing.get(p.from)) return; // only phones this PC has paired may start games
      let result: { ok: boolean; error?: string };
      try { result = this.hooks.onGameLaunch ? await this.hooks.onGameLaunch(p.from, p.gameId) : { ok: false, error: 'not_supported' }; }
      catch (error) { result = { ok: false, error: String(error instanceof Error ? error.message : error).slice(0, 120) }; }
      this.sendRaw({ type: 'game.launch.result', payload: { to: p.from, requestId: p.requestId, ok: result.ok, ...(result.ok ? {} : { error: result.error ?? 'launch_failed' }) } });
      return;
    }
    if (!['sdp.offer','sdp.answer','ice.candidate','session.close','session.open','session.state','telemetry.report'].includes(m.type)) return;
    const p = m.payload; if (!p || typeof p.sessionId !== 'string' || typeof p.from !== 'string' || typeof p.to !== 'string' || !Number.isSafeInteger(p.sequence) || typeof p.signature !== 'string' || typeof p.data !== 'object') return;
    let session = this.sessions.get(p.sessionId); let opened = false;
    if (!session && m.type === 'session.open' && p.to === this.identity.deviceId && this.sessions.size < 4) {
      try { session = new SessionSecurity(p.sessionId, this.identity.deviceId, p.from, 1); session.transition('negotiating'); opened = true; } catch { return; }
    }
    if (!session || p.from !== this.identity.deviceId && p.to !== this.identity.deviceId) return;
    const peer = p.from === this.identity.deviceId ? p.to : p.from; const paired = this.pairing.get(peer); if (!paired) return;
    const secure: SecureMessage = { protocol:'FORGE', version:1, type:m.type, sessionId:p.sessionId, sequence:p.sequence, timestamp:Number(p.timestamp), from:p.from, to:p.to, payload:p.data, signature:p.signature };
    if (!session.validateInbound(secure, paired.publicKey)) return;
    if (m.type === 'session.open') { if (opened) { this.sessions.set(p.sessionId, session); this.hooks.onSessionOpen?.(peer, p.sessionId); } return; }
    if (m.type === 'session.state' && typeof p.data?.state === 'string') this.hooks.onSessionState?.(p.data.state as SessionState, peer, p.sessionId); else this.hooks.onSignal?.(secure);
  }
}
function cryptoRandomId() { return randomBytes(18).toString('base64url'); }

export function createWebSocketTransport(url: string): SignalingTransport {
  const WS = (globalThis as any).WebSocket as (new (url: string) => SignalingTransport) | undefined; if (!WS) throw new Error('WebSocket runtime is unavailable'); return new WS(url);
}
